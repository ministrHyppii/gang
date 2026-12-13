import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { tables } from './schema.ts';
import type { Row, Store, Transaction } from './schema.ts';

export function sqlite(path: string): Store {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  for (const table of tables) db.exec(`
    CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, scope TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ${table}_scope ON ${table}(scope);
  `);
  const tx: Transaction = {
    async get<T extends Row>(table: typeof tables[number], id: string) {
      const row = db.prepare(`SELECT payload FROM ${table} WHERE id = ?`).get(id);
      return row ? JSON.parse(String(row.payload)) as T : undefined;
    },
    async list<T extends Row>(table: typeof tables[number], scope?: string) {
      const rows = scope === undefined ? db.prepare(`SELECT payload FROM ${table}`).all()
        : db.prepare(`SELECT payload FROM ${table} WHERE scope = ?`).all(scope);
      return rows.map(row => JSON.parse(String(row.payload)) as T);
    },
    async put(table, row) {
      db.prepare(`INSERT INTO ${table}(id,scope,payload) VALUES(?,?,?)
        ON CONFLICT(id) DO UPDATE SET scope=excluded.scope,payload=excluded.payload`).run(row.id, row.scope, JSON.stringify(row));
    },
    async remove(table, id) { db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id); },
  };
  let queue: Promise<unknown> = Promise.resolve();
  return {
    run<T>(work: (tx: Transaction) => Promise<T>) {
      const current = queue.then(async () => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const value = await work(tx);
          db.exec('COMMIT');
          return value;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      });
      queue = current.catch(() => undefined);
      return current;
    },
  };
}
