import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { backupTables } from '../database/schema.ts';
import type { Row } from '../database/schema.ts';
import type { Me } from '../backend/src/types.ts';

test('Cloudflare Worker: Turnstile, Discord, конкурентное голосование и перенос SQLite', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slay-cloudflare-'));
  const origin = 'https://award.example';
  const token = 'local-test-maintenance-token-at-least-32';
  const ownerId = '100000000000000001';
  const entry = join(directory, 'worker.mjs');
  await build({
    entryPoints: ['backend/src/worker.ts'], outfile: entry, format: 'esm', bundle: true,
    platform: 'node', external: ['cloudflare:workers'], logLevel: 'silent',
  });
  const settings = (store: string, disabled: boolean) => convertV4MiniflareOptions({
    modules: true as const, modulesRoot: directory, scriptPath: entry, compatibilityDate: '2026-12-08', compatibilityFlags: ['nodejs_compat'],
    durableObjects: { AWARD_DB: { className: 'AwardDatabase', useSQLite: true } },
    resourcePersistencePath: join(directory, store),
    bindings: {
      APP_ENV: 'production', APP_ORIGIN: origin, OWNER_DISCORD_ID: ownerId, TURNSTILE_SITE_KEY: 'test-site',
      TURNSTILE_SECRET_KEY: 'test-turnstile-secret', DISCORD_CLIENT_ID: 'test-discord-id', DISCORD_CLIENT_SECRET: 'test-discord-secret',
      PUBLIC_DISABLED: String(disabled), MAINTENANCE_TOKEN: token,
    },
    outboundService: async request => {
      const url = new URL(request.url);
      if (url.hostname === 'challenges.cloudflare.com') {
        const input = new URLSearchParams(await request.text());
        assert.equal(input.get('secret'), 'test-turnstile-secret');
        return Response.json({
          success: true, hostname: input.get('response') === 'wrong-host' ? 'other.example' : 'award.example', action: 'discord_login',
        });
      }
      if (url.pathname === '/api/v10/oauth2/token') return Response.json({ access_token: 'test-access-token' });
      if (url.pathname === '/api/v10/users/@me') return Response.json({ id: ownerId, username: 'operator', avatar: null });
      return Response.json({}, { status: 502 });
    },
  });
  const mf = new Miniflare(settings('origin-db', false));
  const call = (path: string, method = 'GET', body?: unknown, headers?: Record<string, string>) => mf.dispatchFetch(origin + path, {
    method, redirect: 'manual', headers: { origin, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const maintenance = (path: string, method = 'GET', body?: unknown) =>
    call('/api/maintenance/' + path, method, body, { authorization: 'Bearer ' + token });
  try {
    const site = await call('/api/site');
    assert.equal(site.status, 200, await site.text());
    assert.equal((await maintenance('export?table=users')).status, 404);
    assert.equal((await call('/api/auth/start', 'POST', { captcha: 'wrong-host' })).status, 403);
    const start = await call('/api/auth/start', 'POST', { captcha: 'valid-in-test' });
    assert.equal(start.status, 200);
    const from = start.headers.getSetCookie()[0].split(';')[0];
    const state = new URL((await start.json() as { url: string }).url).searchParams.get('state');
    const login = await call(`/api/auth/callback?state=${state}&code=callback-code`, 'GET', undefined, { cookie: from });
    assert.equal(login.status, 303, login.status === 303 ? '' : await login.text());
    assert.equal(login.headers.getSetCookie().length, 2);
    assert.match(login.headers.getSetCookie()[0], /^__Host-slay_session=/);
    const cookie = login.headers.getSetCookie()[0].split(';')[0];
    const profile = (await (await call('/api/me', 'GET', undefined, { cookie })).json() as Me).profile;
    assert.equal(profile?.role, 'owner');
    const auth = { cookie, 'x-csrf-token': profile!.csrf };
    const suggestionResponse = await call('/api/suggestions', 'POST', {
      title: 'Номинация месяца', kind: 'nomination', details: 'Предлагаю добавить номинацию для активных банд.',
    }, auth);
    assert.equal(suggestionResponse.status, 201, await suggestionResponse.clone().text());
    const suggestion = await suggestionResponse.json() as { id: string; status: string };
    assert.equal(suggestion.status, 'На рассмотрении');
    assert.equal((await call('/api/admin/suggestions', 'GET', undefined, auth)).status, 200);
    assert.equal((await call(`/api/admin/suggestions/${suggestion.id}`, 'PATCH', { status: 'Принято', closed: false }, auth)).status, 200);
    assert.equal((await call(`/api/suggestions/${suggestion.id}/messages`, 'POST', { body: 'Спасибо за ответ.' }, auth)).status, 201);
    const suggestionMessages = await (await call(`/api/suggestions/${suggestion.id}/messages`, 'GET', undefined, auth)).json() as { body: string }[];
    assert.equal(suggestionMessages.length, 2);
    assert.equal(suggestionMessages[1].body, 'Спасибо за ответ.');
    assert.equal((await call(`/api/admin/suggestions/${suggestion.id}`, 'PATCH', { status: 'Завершено', closed: true }, auth)).status, 200);
    assert.equal((await call(`/api/suggestions/${suggestion.id}/messages`, 'POST', { body: 'Повторное сообщение.' }, auth)).status, 409);
    for (const id of ['one', 'two']) {
      assert.equal((await call('/api/admin/records/nominees', 'PUT', {
        value: { id, title: id, description: '', image: '', video: '', socials: [] },
      }, auth)).status, 200);
      assert.equal((await call('/api/admin/records/nomination_members', 'PUT', {
        value: { id, nominationId: 'best-gang', nomineeId: id, order: 0, status: 'visible' },
      }, auth)).status, 200);
    }
    const now = Date.now();
    const period = { id: 'main', startsAt: new Date(now - 10000).toISOString(), endsAt: new Date(now + 60000).toISOString(), status: 'scheduled', publication: 'auto' };
    assert.equal((await call('/api/admin/period', 'PUT', period, auth)).status, 200);
    const parallel = await Promise.all(['one', 'two'].map(id => call('/api/vote/best-gang', 'PUT', { memberIds: [id], revision: 0 }, auth)));
    assert.deepEqual(parallel.map(result => result.status).sort(), [200, 409]);
    assert.deepEqual(await (await call('/api/results')).json(), { published: false, status: 'open' });
    assert.equal((await call('/api/admin/period', 'PUT', { ...period, status: 'ended' }, auth)).status, 200);
    const results = await (await call('/api/results')).json();

    await mf.setOptions(settings('origin-db', true));
    assert.equal((await call('/api/site')).status, 503);
    assert.equal((await call('/api/maintenance/export?table=votes')).status, 404);
    const data = Object.fromEntries(await Promise.all(backupTables.map(async table => {
      const response = await maintenance('export?table=' + table);
      assert.equal(response.status, 200);
      return [table, (await response.json() as { rows: Row[] }).rows] as const;
    })));
    assert.equal(data.votes.length, 1);
    await mf.setOptions(settings('target-db', true));
    const transfer = '95628962-f40a-463c-b41b-7f6d2fb0353e';
    const counts = Object.fromEntries(Object.entries(data).map(([table, rows]) => [table, rows.length]));
    assert.equal((await maintenance('restore/start', 'POST', { transfer, counts })).status, 200);
    assert.equal((await maintenance('restore/finish', 'POST', { transfer })).status, 409);
    for (const [table, rows] of Object.entries(data)) {
      if (rows.length) assert.equal((await maintenance('restore/batch', 'POST', { transfer, table, rows })).status, 200);
    }
    assert.equal((await maintenance('restore/finish', 'POST', { transfer })).status, 200);
    assert.equal((await maintenance('restore/start', 'POST', { transfer, counts })).status, 409);
    await mf.setOptions(settings('target-db', false));
    assert.deepEqual(await (await call('/api/results')).json(), results);
    assert.equal((await (await call('/api/me', 'GET', undefined, { cookie })).json() as Me).profile, null);
  } finally {
    await mf.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
