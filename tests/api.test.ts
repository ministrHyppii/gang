import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqlite } from '../database/sqlite.ts';
import { config, digest } from '../backend/src/auth.ts';
import type { Session } from '../backend/src/auth.ts';
import type { Result, User } from '../backend/src/model.ts';
import { theme } from '../backend/src/model.ts';
import { makeApi } from '../backend/src/api.ts';
import { bootstrap, defaultTheme } from '../backend/src/service.ts';

const owner = '100000000000000001';
const user = '100000000000000002';
const moderator = '100000000000000003';
const origin = 'http://localhost:3000';
const csrf = 'valid-test-token';
const date = (delta: number) => new Date(Date.now() + delta).toISOString();
async function setup(external?: typeof fetch, captcha = false) {
  const store = sqlite(':memory:');
  await bootstrap(store);
  await store.run(async tx => {
    for (const id of [owner, user, moderator]) {
      await tx.put<User>('users', { id, scope: '', name: 'Пользователь', avatar: '', createdAt: Date.now() });
      await tx.put<Session>('sessions', { id: digest(id), scope: 'session', userId: id, csrf, expires: Date.now() + 60_000 });
    }
    await tx.put('user_roles', { id: moderator, scope: 'moderator', role: 'moderator' });
  });
  const app = makeApi(store, {
    ...config(), origin, ownerId: owner, clientId: 'discord-client', clientSecret: 'discord-secret', secure: false,
    captchaSiteKey: captcha ? 'public-captcha' : '', captchaSecret: captcha ? 'private-captcha' : '',
  }, external);
  function call(path: string, method = 'GET', body?: unknown, id?: string, extra?: Record<string, string>) {
    return app(new Request(origin + path, {
      method,
      headers: { origin, 'content-type': 'application/json', ...(id ? { cookie: 'slay_session=' + id, 'x-csrf-token': csrf } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), '127.0.0.1');
  }
  async function put(table: string, value: unknown, confirmed = false, actor = owner) {
    return call('/api/admin/records/' + table, 'PUT', { value, confirmed }, actor);
  }
  async function addMembers() {
    for (const id of ['one', 'two']) {
      assert.equal((await put('nominees', { id, title: id, description: '', image: '', video: '', socials: [] })).status, 200);
      assert.equal((await put('nomination_members', { id: 'm-' + id, nominationId: 'best-gang', nomineeId: id, order: 0, status: 'visible' })).status, 200);
    }
  }
  const period = (publication: 'auto' | 'manual' = 'auto', status = 'scheduled') => call('/api/admin/period', 'PUT', { id: 'main', startsAt: date(-10_000), endsAt: date(3600_000), status, publication }, owner);
  return { app, store, call, put, addMembers, period };
}

test('бюллетень сохраняется атомарно, конкурентный запрос получает 409, промежуточный итог закрыт', async () => {
  const { call, addMembers, period } = await setup();
  await addMembers();
  assert.equal((await period()).status, 200);
  assert.equal((await call('/api/vote/best-gang', 'PUT', { memberIds: ['m-one'], revision: 0 })).status, 401);
  assert.equal((await call('/api/vote/best-gang', 'PUT', { memberIds: ['m-one', 'm-two'], revision: 0 }, user)).status, 422);
  const responses = await Promise.all(['m-one', 'm-two'].map(id => call('/api/vote/best-gang', 'PUT', { memberIds: [id], revision: 0 }, user)));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const vote = await (await call('/api/vote/best-gang', 'GET', undefined, user)).json();
  assert.equal(vote.revision, 1);
  assert.equal(vote.memberIds.length, 1);
  assert.equal((await call('/api/vote/best-gang', 'PUT', { memberIds: [], revision: 1 }, user)).status, 409);
  assert.deepEqual(await (await call('/api/results')).json(), { published: false, status: 'open' });
  const site = await (await call('/api/site')).text();
  assert.doesNotMatch(site, /"count"|"percent"|"place"|"tallies"|"results":/);
  assert.equal((await call('/api/admin/stats', 'GET', undefined, user)).status, 403);
  const stats: { counts: { votes: number }; results: Result[] } = await (await call('/api/admin/stats', 'GET', undefined, owner)).json();
  assert.equal(stats.counts.votes, 1);
  assert.equal(stats.results.find(row => row.nominationId === 'best-gang')?.entries[0].count, 1);
  assert.equal((await call('/api/admin/results.csv', 'GET', undefined, owner)).headers.get('Content-Type'), 'text/csv; charset=utf-8');
});

test('правила меняются только с подтверждением, перенос сохраняет исторические голоса, отчёт требует публикации', async () => {
  const { call, put, addMembers, period } = await setup();
  await addMembers();
  await period('manual');
  const nomination = (await (await call('/api/site')).json()).nominations.find((item: { id: string }) => item.id === 'best-gang');
  assert.equal((await put('nominations', { ...nomination, canChange: true, limit: 2 })).status, 409);
  assert.equal((await put('nominations', { ...nomination, canChange: true, limit: 2 }, true)).status, 200);
  assert.equal((await call('/api/vote/best-gang', 'PUT', { memberIds: ['m-one', 'm-two'], revision: 0 }, user)).status, 200);
  assert.equal((await call('/api/vote/best-gang', 'PUT', { memberIds: ['m-one'], revision: 1 }, user)).status, 200);
  const member = { id: 'm-one', nominationId: 'best-event', nomineeId: 'one', order: 0, status: 'visible' };
  assert.equal((await put('nomination_members', member)).status, 409);
  const moved = await put('nomination_members', member, true);
  assert.equal(moved.status, 200);
  assert.notEqual((await moved.json()).id, member.id);
  assert.deepEqual((await (await call('/api/vote/best-gang', 'GET', undefined, user)).json()).memberIds, ['m-one']);
  const note = { id: 'report', title: 'Отчёт', body: 'Содержимое отчёта', image: '', targetId: '', placement: 'results', draft: false, pinned: true, publishAt: null, color: '#ffffff', kind: 'info' };
  assert.equal((await put('announcements', note)).status, 200);
  assert.doesNotMatch(await (await call('/api/site')).text(), /Содержимое отчёта/);
  assert.equal((await period('manual', 'ended')).status, 200);
  assert.deepEqual(await (await call('/api/results')).json(), { published: false, status: 'ended' });
  assert.equal((await call('/api/vote/best-gang', 'PUT', { memberIds: ['m-two'], revision: 2 }, user)).status, 409);
  assert.equal((await call('/api/admin/results/publish', 'POST', {}, owner)).status, 200);
  const results = await (await call('/api/results')).json();
  assert.equal(results.published, true);
  assert.equal(results.announcements[0].id, 'report');
  assert.equal(results.results.find((row: Result) => row.nominationId === 'best-gang').total, 0);
  assert.equal((await period()).status, 409);
  assert.equal((await put('nomination_members', { ...member, nominationId: 'best-gang', status: 'disqualified' }, true)).status, 409);
});

test('истёкший серверный дедлайн публикует снимок и отсекает голос, часы клиента игнорируются', async () => {
  const { call, addMembers, store } = await setup();
  await addMembers();
  await store.run(tx => tx.put('voting_periods', { id: 'main', scope: '', startsAt: date(-10_000), endsAt: date(-10), status: 'scheduled', publication: 'auto' }));
  assert.equal((await call('/api/vote/best-gang', 'PUT', { memberIds: ['m-one'], revision: 0 }, user, { 'x-client-time': date(-500_000) })).status, 409);
  const results = await (await call('/api/results')).json();
  assert.equal(results.published, true);
  assert.equal(results.results.find((row: Result) => row.nominationId === 'best-gang').total, 0);
  assert.deepEqual(await (await call('/api/results')).json(), results);
});

test('CMS сохраняет черновики, публикации, версии и защищает роль и CSRF', async () => {
  const { call } = await setup();
  const theme = { ...defaultTheme, name: 'Новый сезон' };
  const draft = { action: 'draft', revision: 0, value: theme };
  assert.equal((await call('/api/admin/theme', 'PUT', draft, owner, { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await call('/api/admin/theme', 'PUT', draft, owner, { 'x-csrf-token': 'invalid' })).status, 403);
  assert.equal((await call('/api/admin/theme', 'PUT', draft, moderator)).status, 403);
  assert.equal((await call('/api/admin/role', 'PUT', { id: user, role: 'admin' }, user)).status, 403);
  assert.equal((await call('/api/admin/theme', 'PUT', draft, owner)).status, 200);
  assert.equal((await (await call('/api/site')).json()).theme.name, defaultTheme.name);
  assert.equal((await call('/api/admin/theme', 'PUT', { action: 'publish', revision: 0, value: theme }, owner)).status, 409);
  const malicious = { ...theme, nav: [{ title: 'Опасная ссылка', url: 'javascript:alert(1)' }] };
  assert.equal((await call('/api/admin/theme', 'PUT', { action: 'publish', revision: 1, value: malicious }, owner)).status, 422);
  assert.equal((await call('/api/admin/theme', 'PUT', { action: 'publish', revision: 1, value: theme }, owner)).status, 200);
  assert.equal((await (await call('/api/site')).json()).theme.name, theme.name);
  const versions = await (await call('/api/admin/history?scope=theme:main', 'GET', undefined, owner)).json();
  assert.equal(versions.length, 2);
  assert.equal((await call('/api/admin/history/restore', 'POST', { id: versions[1].id, revision: 2 }, owner)).status, 200);
  assert.equal((await call('/api/admin/role', 'PUT', { id: user, role: 'admin' }, owner)).status, 200);
  assert.equal((await call('/api/admin/stats', 'GET', undefined, user)).status, 200);
});

test('OAuth требует CAPTCHA, связывает state с браузером, создаёт HttpOnly-сессию и удаляет её при выходе', async () => {
  const upstreams: string[] = [];
  const external: typeof fetch = async (target, options) => {
    const url = String(target);
    upstreams.push(url);
    if (url.includes('/turnstile/v0/siteverify')) {
      assert.equal((options?.body as URLSearchParams).get('secret'), 'private-captcha');
      return Response.json({ success: true, hostname: 'localhost', action: 'discord_login' });
    }
    if (url.includes('oauth2/token')) {
      assert.equal((options?.body as URLSearchParams).get('redirect_uri'), origin + '/api/auth/callback');
      assert.equal((options?.body as URLSearchParams).get('client_secret'), 'discord-secret');
      return Response.json({ access_token: 'discord-access-token' });
    }
    assert.equal((options?.headers as { authorization: string }).authorization, 'Bearer discord-access-token');
    return Response.json({ id: owner, username: 'owner_from_discord', avatar: null });
  };
  const { call } = await setup(external, true);
  assert.equal((await call('/api/auth/start', 'POST', { returnTo: '/admin' })).status, 422);
  const start = await call('/api/auth/start', 'POST', { returnTo: '/admin', captcha: 'token' });
  assert.equal(start.status, 200);
  const stateCookie = start.headers.getSetCookie()[0].split(';')[0];
  const auth = new URL((await start.json()).url);
  assert.equal(auth.hostname, 'discord.com');
  assert.equal(auth.searchParams.get('scope'), 'identify');
  const callback = `/api/auth/callback?state=${auth.searchParams.get('state')}&code=discord-code`;
  assert.equal((await call(callback)).status, 400);
  const done = await call(callback, 'GET', undefined, undefined, { cookie: stateCookie });
  assert.equal(done.status, 303);
  assert.equal(done.headers.get('location'), '/admin');
  assert.match(done.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax/);
  const session = done.headers.getSetCookie()[0].split(';')[0];
  const me = await (await call('/api/me', 'GET', undefined, undefined, { cookie: session })).json();
  assert.equal(me.profile.role, 'owner');
  assert.equal(me.profile.user.name, 'owner_from_discord');
  assert.equal((await call(callback, 'GET', undefined, undefined, { cookie: stateCookie })).status, 400);
  assert.equal(upstreams.length, 3);
  assert.equal((await call('/api/auth/logout', 'POST', undefined, undefined, { cookie: session, 'x-csrf-token': me.profile.csrf })).status, 200);
  assert.equal((await (await call('/api/me', 'GET', undefined, undefined, { cookie: session })).json()).profile, null);
});

test('скрытые блоки, будущие объявления и недоступные категории отфильтрованы в API', async () => {
  const { call, put } = await setup();
  const data = {
    id: 'home', title: 'Главная', blocks: [
      { id: 'hidden', type: 'heading', title: 'Скрытый блок', body: '', image: '', url: '', targetId: '', hidden: true },
      { id: 'visible', type: 'heading', title: 'Видимый блок', body: '', image: '', url: '', targetId: '', hidden: false },
    ],
  };
  assert.equal((await call('/api/admin/page', 'PUT', { action: 'publish', revision: 1, value: data }, owner)).status, 200);
  const note = { id: 'future', title: 'Будущая заметка', body: 'Содержимое', image: '', targetId: '', placement: 'global', draft: false, pinned: false, publishAt: date(3600_000), color: '#ffffff', kind: 'info' };
  assert.equal((await put('announcements', note)).status, 200);
  assert.equal((await put('announcements', { ...note, id: 'category-note', title: 'Скрытая заметка', placement: 'category', targetId: 'gangs', publishAt: null })).status, 200);
  const category = (await (await call('/api/site')).json()).categories[0];
  assert.equal((await put('categories', { ...category, status: 'hidden' }, true)).status, 200);
  const site = await (await call('/api/site')).text();
  assert.match(site, /Видимый блок/);
  assert.doesNotMatch(site, /Скрытый блок|Будущая заметка|Скрытая заметка|Лучшая банда/);
});

test('лимит, повтор того же бюллетеня, пауза и индивидуальный дедлайн', async () => {
  const { call, addMembers, period, put } = await setup();
  await addMembers();
  const nomination = (await (await call('/api/site')).json()).nominations.find((row: { id: string }) => row.id === 'best-gang');
  await put('nominations', { ...nomination, limit: 2, canChange: true });
  await period();
  const data = { memberIds: ['m-one', 'm-two'], revision: 0 };
  const first = await call('/api/vote/best-gang', 'PUT', data, user);
  const duplicate = await call('/api/vote/best-gang', 'PUT', data, user);
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), await first.json());
  await period('auto', 'paused');
  assert.equal((await call('/api/vote/best-gang', 'PUT', { memberIds: ['m-two'], revision: 1 }, user)).status, 409);
  await period();
  await put('nominations', { ...nomination, endsAt: date(-1), canChange: true }, true);
  assert.equal((await call('/api/vote/best-gang', 'PUT', { memberIds: ['m-two'], revision: 1 }, user)).status, 409);
  assert.equal((await (await call('/api/admin/stats', 'GET', undefined, owner)).json()).counts.votes, 2);
});

test('фото в номинации заменяет общее фото, старые записи показывают общее', async () => {
  const { call, put } = await setup();
  const commonImage = '/assets/games.webp';
  const customImage = 'https://example.com/candidate.webp';
  assert.equal((await put('nominees', { id: 'crew', title: 'Банда', description: '', image: commonImage, video: '', socials: [] })).status, 200);
  const member = { id: 'crew-main', nominationId: 'best-gang', nomineeId: 'crew', order: 0, status: 'visible' };
  assert.equal((await put('nomination_members', { ...member, image: customImage })).status, 200);
  assert.equal((await put('nomination_members', { ...member, id: 'crew-event', nominationId: 'best-event' })).status, 200);
  async function image(id: string) {
    const site = await (await call('/api/site')).json() as import('../backend/src/types.ts').PublicSite;
    return site.nominations.find(row => row.id === id)?.members[0].nominee.image;
  }
  assert.equal(await image('best-gang'), customImage);
  assert.equal(await image('best-event'), commonImage);
  assert.equal((await put('nomination_members', { ...member, order: 1 })).status, 200);
  assert.equal(await image('best-gang'), customImage);
  assert.equal((await put('nomination_members', { ...member, image: '' })).status, 200);
  assert.equal(await image('best-gang'), commonImage);
});

test('обновление поставляемых надписей сохраняет настройки редактора и существующие ID', async () => {
  const store = sqlite(':memory:');
  const old = { ...defaultTheme, name: 'SLAY AWARD', heroTitle: 'SLAY\nAWARD', accent: '#aabbcc' };
  await store.run(async tx => {
    await tx.put('settings', { id: 'initialized', scope: '' });
    await tx.put('theme_settings', { id: 'main', scope: '', draft: { ...old, heroTitle: 'Заголовок владельца' }, published: old, revision: 3 });
    await tx.put('categories', { id: 'streamers', scope: '', title: 'Стримеры', description: 'Люди, ради которых мы открывали трансляции.', image: '/assets/streamers.webp', order: 0, status: 'visible' });
    await tx.put('nominations', { id: 'streamer', scope: 'streamers', categoryId: 'streamers', title: 'Стример года', description: '', rules: '' });
  });
  await bootstrap(store);
  await bootstrap(store);
  await store.run(async tx => {
    const theme = await tx.get<import('../backend/src/service.ts').Document<typeof defaultTheme>>('theme_settings', 'main');
    assert.equal(theme?.published?.name, 'Gang Award');
    assert.equal(theme?.published?.heroTitle, 'GANG\nAWARD');
    assert.equal(theme?.draft.heroTitle, 'Заголовок владельца');
    assert.equal(theme?.draft.accent, '#aabbcc');
    assert.equal((await tx.get<import('../backend/src/model.ts').Nomination>('nominations', 'streamer'))?.title, 'Лучшая банда');
  });
});

test('предложка принимает 10 заявок в час и возвращает понятный ответ при превышении лимита', async () => {
  const { call } = await setup();
  for (let index = 0; index < 10; index++) {
    const response = await call('/api/suggestions', 'POST', {
      title: `Предложение ${index}`, kind: 'other', details: 'Подробное описание предложения для проверки лимита.',
    }, user);
    assert.equal(response.status, 201);
  }
  const limited = await call('/api/suggestions', 'POST', {
    title: 'Ещё предложение', kind: 'other', details: 'Подробное описание одиннадцатого предложения.',
  }, user);
  assert.equal(limited.status, 429);
  assert.match((await limited.json()).error, /10 предложений в час/);
});

test('расписание медиа принимает прямые видео и проверяет окно и домены эфира', () => {
  const start = new Date(Date.now() + 60_000).toISOString();
  const end = new Date(Date.now() + 3_600_000).toISOString();
  assert.equal(theme.safeParse({ ...defaultTheme, featureEnabled: true, featureType: 'video', featureUrl: 'https://cdn.example/video.mp4', featureStartsAt: start, featureEndsAt: end }).success, true);
  assert.equal(theme.safeParse({ ...defaultTheme, featureEnabled: true, featureType: 'stream', featureUrl: 'https://www.youtube.com/embed/abc', featureStartsAt: start, featureEndsAt: end }).success, true);
  assert.equal(theme.safeParse({ ...defaultTheme, featureEnabled: true, featureType: 'stream', featureUrl: 'https://untrusted.example/embed/abc' }).success, false);
  assert.equal(theme.safeParse({ ...defaultTheme, featureStartsAt: end, featureEndsAt: start }).success, false);
});
