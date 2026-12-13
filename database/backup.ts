import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { backupTables as persistent, tables } from './schema.ts';
import { sqlite } from './sqlite.ts';
import { createDriver, ydb } from './ydb.ts';

const [operation, filename] = process.argv.slice(2);
if (!filename || !['export', 'restore'].includes(operation)) throw new Error('Использование: npm run db:backup -- export|restore путь.json');
const connection = process.env.YDB_CONNECTION_STRING;
const driver = connection ? createDriver(connection) : undefined;
const store = driver ? ydb(driver) : sqlite(process.env.SQLITE_PATH || '.data/slay.sqlite');
const backup = z.object({
  version: z.literal(1), exportedAt: z.string(),
  tables: z.record(z.enum(persistent), z.array(z.looseObject({ id: z.string().min(1), scope: z.string() }))),
});
try {
  if (driver && !await driver.ready(10_000)) throw new Error('YDB недоступна');
  if (operation === 'export') {
    const data = await store.run(async tx => {
      const result = {};
      for (const table of persistent) Object.assign(result, { [table]: await tx.list(table) });
      return { version: 1, exportedAt: new Date().toISOString(), tables: result };
    });
    await writeFile(filename, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  } else {
    const data = backup.parse(JSON.parse(await readFile(filename, 'utf8')));
    await store.run(async tx => {
      for (const table of tables) if ((await tx.list(table)).length) throw new Error('Восстановление возможно только в пустую базу');
    });
    for (const table of persistent) {
      const rows = data.tables[table];
      if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error(`Повторяются ключи в таблице ${table}`);
    }
    for (const table of [...persistent.filter(table => table !== 'settings'), 'settings'] as const) {
      const rows = data.tables[table];
      for (let start = 0; start < rows.length; start += 40) {
        await store.run(async tx => {
          for (const row of rows.slice(start, start + 40)) await tx.put(table, row);
        });
      }
    }
  }
  console.log(operation === 'export' ? 'Копия сохранена' : 'Копия восстановлена');
} finally { await driver?.destroy(); }
