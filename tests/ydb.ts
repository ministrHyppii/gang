import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sdk from 'ydb-sdk';
import { createDriver, ydb } from '../database/ydb.ts';
import { bootstrap, finalize, getPeriod, saveVote } from '../backend/src/service.ts';
import type { Member, Nominee, Period } from '../backend/src/model.ts';

const endpoint = process.env.SLAY_TEST_YDB;
if (!endpoint || !/^grpc:\/\/(127\.0\.0\.1|localhost):\d+[/?]/.test(endpoint)) throw new Error('Укажите SLAY_TEST_YDB для пустой локальной YDB');
const driver = createDriver(endpoint, new sdk.AnonymousAuthService());
try {
  if (!await driver.ready(10_000)) throw new Error('Локальная YDB недоступна');
  const migration = await readFile(new URL('../database/migrations/001_initial.yql', import.meta.url), 'utf8');
  for (const statement of migration.split(';').map(part => part.trim()).filter(Boolean)) {
    await driver.queryClient.do({ fn: async session => {
      const response = await session.execute({ text: statement });
      await response.opFinished;
    } });
  }
  const store = ydb(driver);
  await bootstrap(store);
  await store.run(async tx => {
    await tx.put<Period>('voting_periods', { id: 'main', scope: '', status: 'scheduled', publication: 'auto', startsAt: new Date(Date.now() - 10_000).toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString() });
    for (const id of ['one', 'two']) {
      await tx.put<Nominee>('nominees', { id, title: id, description: '', scope: '', image: '', socials: [], video: '' });
      await tx.put<Member>('nomination_members', { id, order: 0, scope: 'best-gang', status: 'visible', nomineeId: id, nominationId: 'best-gang' });
    }
  });
  const list = await store.run(tx => tx.list<Member>('nomination_members', 'best-gang'));
  assert.equal(list.length, 2);
  const parallel = await Promise.allSettled(['one', 'two'].map(id => saveVote(store, '100000000000000001', 'best-gang', { memberIds: [id], revision: 0 })));
  assert.deepEqual(parallel.map(value => value.status).sort(), ['fulfilled', 'rejected']);
  const error = parallel.find(value => value.status === 'rejected');
  assert.equal(error?.reason.status, 409);
  const snapshot = await store.run(async tx => finalize(tx, await getPeriod(tx), Date.now() + 120_000));
  assert.equal(snapshot?.results.find(row => row.nominationId === 'best-gang')?.total, 1);
  console.log('YDB: миграция, индекс, конкурентное голосование и фиксация итогов прошли.');
} finally { await driver.destroy(); }
