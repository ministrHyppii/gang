import { AsyncLocalStorage } from 'node:async_hooks';
import sdk from 'ydb-sdk';
import type { Row, Store, Table, Transaction } from './schema.ts';
const { Driver, TokenAuthService, TypedValues } = sdk;

export const invocationToken = new AsyncLocalStorage<string>();
export function createDriver(connectionString: string, authService?: import('ydb-sdk').IAuthService) {
  const endpoint = new URL(connectionString);
  const database = endpoint.searchParams.get('database');
  if (database && (!endpoint.pathname || endpoint.pathname === '/')) {
    endpoint.pathname = database;
    endpoint.searchParams.delete('database');
  }
  return new Driver({
    connectionString: endpoint.toString(),
    poolSettings: { minLimit: 0, maxLimit: 8 },
    authService: authService ?? {
      async getAuthMetadata() {
        const token = invocationToken.getStore() ?? process.env.YDB_IAM_TOKEN;
        if (!token) throw new Error('Для YDB требуется IAM-токен сервисного аккаунта');
        return new TokenAuthService(token).getAuthMetadata();
      },
    },
  });
}

export function ydb(driver: ReturnType<typeof createDriver>): Store {
  return {
    run<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
      return driver.queryClient.doTx({
        fn: async session => {
          type Params = Record<string, ReturnType<typeof TypedValues.utf8>>;
          let queue: Promise<unknown> = Promise.resolve();
          const query = <R extends Row>(statement: string, params: Params = {}) => {
            const next = queue.then(async () => {
              const text = Object.keys(params).map(key => `DECLARE ${key} AS Utf8;`).join('\n') + '\n' + statement;
              const execution = await session.execute({ text, parameters: params });
              const rows: R[] = [];
              for await (const set of execution.resultSets) {
                for await (const row of set.rows) rows.push(JSON.parse(row.payload) as R);
              }
              await execution.opFinished;
              return rows;
            });
            queue = next;
            return next;
          };
          const tx: Transaction = {
            async get<R extends Row>(table: Table, id: string): Promise<R | undefined> {
              return (await query<R>(`SELECT payload FROM \`${table}\` WHERE id = $id;`, { $id: TypedValues.utf8(id) }))[0];
            },
            list<R extends Row>(table: Table, scope?: string) {
              return scope === undefined ? query<R>(`SELECT payload FROM \`${table}\`;`)
                : query<R>(`SELECT payload FROM \`${table}\` VIEW by_scope WHERE scope = $scope;`, { $scope: TypedValues.utf8(scope) });
            },
            async put(table, row) {
              await query(`UPSERT INTO \`${table}\` (id, scope, payload) VALUES ($id, $scope, $payload);`, {
                $id: TypedValues.utf8(row.id), $scope: TypedValues.utf8(row.scope), $payload: TypedValues.utf8(JSON.stringify(row)),
              });
            },
            async remove(table, id) {
              await query(`DELETE FROM \`${table}\` WHERE id = $id;`, { $id: TypedValues.utf8(id) });
            },
          };
          try { return await work(tx); }
          finally { await queue.catch(() => undefined); }
        },
      });
    },
  };
}
