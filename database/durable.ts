import type { Row, Store, Table, Transaction } from './schema.ts';
import { tables } from './schema.ts';

export function durable(storage: DurableObjectStorage): Store {
  const sql = storage.sql;
  storage.transactionSync(() => {
    sql.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)');
    if (!sql.exec('SELECT version FROM schema_migrations WHERE version=1').toArray().length) {
      for (const table of tables.filter(table => !['suggestions', 'suggestion_messages'].includes(table))) {
        sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, scope TEXT NOT NULL, payload TEXT NOT NULL)`);
        sql.exec(`CREATE INDEX IF NOT EXISTS ${table}_scope ON ${table}(scope)`);
      }
      sql.exec('INSERT INTO schema_migrations (version) VALUES (1)');
    }
    if (!sql.exec('SELECT version FROM schema_migrations WHERE version=2').toArray().length) {
      for (const table of ['suggestions', 'suggestion_messages']) {
        sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY NOT NULL, scope TEXT NOT NULL, payload TEXT NOT NULL)`);
        sql.exec(`CREATE INDEX IF NOT EXISTS ${table}_scope ON ${table}(scope)`);
      }
      sql.exec('INSERT INTO schema_migrations (version) VALUES (2)');
    }
  });
  const tx: Transaction = {
    async get<T extends Row>(table: Table, id: string) {
      const cursor = sql.exec<{ payload: string }>(`SELECT payload FROM ${table} WHERE id = ?`, id);
      for (const row of cursor) return JSON.parse(row.payload) as T;
    },
    async list<T extends Row>(table: Table, scope?: string) {
      const rows = scope === undefined ? sql.exec<{ payload: string }>(`SELECT payload FROM ${table}`)
        : sql.exec<{ payload: string }>(`SELECT payload FROM ${table} WHERE scope = ?`, scope);
      return rows.toArray().map(row => JSON.parse(row.payload) as T);
    },
    async put(table, row) {
      sql.exec(`INSERT INTO ${table}(id,scope,payload) VALUES(?,?,?)
        ON CONFLICT(id) DO UPDATE SET scope=excluded.scope,payload=excluded.payload`, row.id, row.scope, JSON.stringify(row));
    },
    async remove(table, id) { sql.exec(`DELETE FROM ${table} WHERE id = ?`, id); },
  };
  return {
    run(work) {
      // SQLite queries on storage are included in this asynchronous transaction.
      return storage.transaction(() => work(tx));
    },
  };
}
