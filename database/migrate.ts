import { readdir, readFile } from 'node:fs/promises';
import { createDriver } from './ydb.ts';

const endpoint = process.env.YDB_CONNECTION_STRING;
if (!endpoint) throw new Error('Задайте YDB_CONNECTION_STRING и YDB_IAM_TOKEN');
const driver = createDriver(endpoint);
const directory = new URL('./migrations/', import.meta.url);
try {
  if (!await driver.ready(10_000)) throw new Error('YDB недоступна');
  for (const file of (await readdir(directory)).filter(name => name.endsWith('.yql')).sort()) {
    const source = await readFile(new URL(file, directory), 'utf8');
    for (const statement of source.split(';').map(part => part.trim()).filter(Boolean)) {
      await driver.queryClient.do({ fn: async session => {
        const result = await session.execute({ text: statement + ';' });
        await result.opFinished;
      } });
    }
    console.log(file);
  }
} finally {
  await driver.destroy();
}
