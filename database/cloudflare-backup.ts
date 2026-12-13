import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { backupTables, importMarker } from './schema.ts';
import type { Row } from './schema.ts';

const [operation, filename] = process.argv.slice(2);
if (!filename || !['export', 'restore'].includes(operation)) throw new Error('Использование: npm run db:cloudflare -- export|restore путь.json');
const token = process.env.MAINTENANCE_TOKEN;
if (!token || token.length < 32) throw new Error('Задайте MAINTENANCE_TOKEN');
const origin = new URL(process.env.APP_ORIGIN ?? '');
if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname))) {
  throw new Error('Для переноса нужен HTTPS');
}
async function call<T>(path: string, value?: unknown): Promise<T> {
  const response = await fetch(new URL('/api/maintenance/' + path, origin), {
    method: value === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: value === undefined ? undefined : JSON.stringify(value),
    signal: AbortSignal.timeout(45_000),
    redirect: 'error',
  });
  const result = await response.json().catch(() => undefined) as T & { error?: string } | undefined;
  if (!response.ok) throw new Error(`Перенос прерван (${response.status}): ${result?.error ?? path}`);
  return result as T;
}

if (operation === 'export') {
  const tables: Partial<Record<typeof backupTables[number], Row[]>> = {};
  for (const table of backupTables) {
    const rows: Row[] = [];
    let after: string | null = '';
    while (after !== null) {
      const query: URLSearchParams = new URLSearchParams({ table, after });
      const chunk: { rows: Row[]; next: string | null } = await call<{ rows: Row[]; next: string | null }>('export?' + query);
      if (chunk.next !== null && chunk.next <= after) throw new Error('Ошибка пагинации копии');
      rows.push(...chunk.rows);
      after = chunk.next;
    }
    tables[table] = rows;
  }
  await writeFile(filename, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), tables }), { flag: 'wx', mode: 0o600 });
  console.log('Копия сохранена');
} else {
  const raw = await readFile(filename, 'utf8');
  const data = z.object({ version: z.literal(1), tables: z.record(z.enum(backupTables), z.array(z.looseObject({ id: z.string().min(1).max(240), scope: z.string().max(240) }))) }).parse(JSON.parse(raw));
  if (!data.tables.settings.some(row => row.id === 'initialized') || data.tables.settings.some(row => row.id === importMarker)) throw new Error('Некорректная копия настроек');
  const counts = Object.fromEntries(backupTables.map(table => {
    const rows = data.tables[table];
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error(`Повторяются ключи в таблице ${table}`);
    if (rows.some(row => Buffer.byteLength(JSON.stringify(row)) >= 1_900_000)) throw new Error(`Превышен размер записи в таблице ${table}`);
    return [table, rows.length];
  }));
  const id = createHash('sha256').update(raw).digest('hex').slice(0, 32);
  const transfer = [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
  await call('restore/start', { transfer, counts });
  for (const table of backupTables) {
    let rows: Row[] = [];
    let bytes = 0;
    for (const row of data.tables[table]) {
      const size = Buffer.byteLength(JSON.stringify(row)) + 1;
      if (rows.length >= 30 || bytes + size > 1_900_000) {
        await call('restore/batch', { transfer, table, rows });
        rows = [];
        bytes = 0;
      }
      rows.push(row);
      bytes += size;
    }
    if (rows.length) await call('restore/batch', { transfer, table, rows });
  }
  await call('restore/finish', { transfer });
  console.log('Копия восстановлена');
}
