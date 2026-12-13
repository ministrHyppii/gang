import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { backupTables, importMarker, tables } from '../../database/schema.ts';
import type { Row, Store } from '../../database/schema.ts';
import { body } from './api.ts';
import { digest } from './auth.ts';
import { fail, HttpError } from './service.ts';

const tableName = z.enum(backupTables);
const rowInput = z.looseObject({ id: z.string().min(1).max(240), scope: z.string().max(240) });
const identifier = z.guid();
const counts = z.record(tableName, z.number().int().nonnegative());
type Transfer = Row & { transfer: string; counts: z.infer<typeof counts> };
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const respond = (value: unknown, status = 200) => Response.json(value, { status, headers });

export async function maintenance(request: Request, env: { PUBLIC_DISABLED?: string; MAINTENANCE_TOKEN?: string }, storage: DurableObjectStorage, store: Store) {
  const credential = request.headers.get('authorization') ?? '';
  const token = env.MAINTENANCE_TOKEN;
  if (env.PUBLIC_DISABLED !== 'true' || !token || token.length < 32 ||
      !timingSafeEqual(Buffer.from(digest(credential)), Buffer.from(digest('Bearer ' + token)))) {
    return respond({ error: 'Раздел не найден' }, 404);
  }
  const sql = storage.sql;
  const url = new URL(request.url);
  const command = url.pathname.slice('/api/maintenance/'.length);
  try {
    if (command === 'export' && request.method === 'GET') {
      const table = tableName.parse(url.searchParams.get('table'));
      const after = z.string().max(240).parse(url.searchParams.get('after') ?? '');
      if (await store.run(tx => tx.get('settings', importMarker))) fail(409, 'Восстановление не завершено');
      const limit = table === 'media' || table === 'audit_logs' || table === 'pages' || table === 'results' || table === 'content_versions' ? 5 : 100;
      const entries = sql.exec<{ id: string; payload: string }>(`SELECT id, payload FROM ${table} WHERE id > ? ORDER BY id LIMIT ?`, after, limit).toArray();
      return respond({ rows: entries.map(entry => JSON.parse(entry.payload)), next: entries.length === limit ? entries.at(-1)?.id : null });
    }
    if (request.method !== 'POST') return respond({ error: 'Раздел не найден' }, 404);
    if (command === 'restore/start') {
      const input = z.object({ transfer: identifier, counts }).parse(await body(request, 10_000));
      await store.run(async tx => {
        const previous = await tx.get<Transfer>('settings', importMarker);
        if (previous?.transfer === input.transfer && backupTables.every(table => previous.counts[table] === input.counts[table])) return;
        if (tables.some(table => sql.exec(`SELECT 1 FROM ${table} LIMIT 1`).toArray().length)) fail(409, 'Для восстановления нужна пустая база');
        await tx.put<Transfer>('settings', { id: importMarker, scope: '', ...input });
      });
      return respond({ ok: true });
    }
    if (command === 'restore/batch') {
      const input = z.object({ transfer: identifier, table: tableName, rows: z.array(rowInput).min(1).max(80) }).parse(await body(request, 2_000_000));
      if (input.table === 'settings' && input.rows.some(row => row.id === importMarker)) fail(422, 'Служебная запись недопустима');
      await store.run(async tx => {
        const marker = await tx.get<Transfer>('settings', importMarker);
        if (marker?.transfer !== input.transfer) fail(409, 'Сессия восстановления не найдена');
        for (const row of input.rows) await tx.put(input.table, row);
      });
      return respond({ ok: true });
    }
    if (command === 'restore/finish') {
      const input = z.object({ transfer: identifier }).parse(await body(request, 1000));
      await store.run(async tx => {
        const marker = await tx.get<Transfer>('settings', importMarker);
        if (!marker || marker.transfer !== input.transfer) return fail(409, 'Сессия восстановления не найдена');
        for (const table of backupTables) {
          const [{ total }] = sql.exec<{ total: number }>(`SELECT count(*) AS total FROM ${table}`).toArray();
          if (total - Number(table === 'settings') !== marker.counts[table]) fail(409, `Неполный импорт таблицы ${table}`);
        }
        if (!await tx.get('settings', 'initialized')) fail(422, 'В копии нет признака инициализации сайта');
        await tx.remove('settings', importMarker);
      });
      return respond({ ok: true });
    }
    return respond({ error: 'Раздел не найден' }, 404);
  } catch (error) {
    if (error instanceof HttpError) return respond({ error: error.message }, error.status);
    if (error instanceof z.ZodError) return respond({ error: 'Неверный формат запроса переноса' }, 422);
    console.error('Ошибка переноса базы', error instanceof Error ? error.name : 'unknown');
    return respond({ error: 'Ошибка переноса базы' }, 500);
  }
}
