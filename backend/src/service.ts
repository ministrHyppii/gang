import { randomUUID } from 'node:crypto';
import type { Row, Store, Table, Transaction } from '../../database/schema.ts';
import * as m from './model.ts';
import type { Audit, Category, Member, Nomination, Nominee, Page, Period, Result, Snapshot, Tally, Theme, User, Vote, VoteEvent } from './model.ts';

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export const fail = (status: number, message: string): never => { throw new HttpError(status, message); };
export function required<T>(value: T | undefined, message = 'Запись не найдена'): T {
  return value ?? fail(404, message);
}
export const dated = (value: string | null) => value === null ? null : Date.parse(value);
export const byOrder = <T extends { order: number; title?: string }>(a: T, b: T) => a.order - b.order || (a.title ?? '').localeCompare(b.title ?? '', 'ru');
export const emptyPeriod: Period = { id: 'main', scope: '', startsAt: null, endsAt: null, status: 'scheduled', publication: 'auto' };
export const defaultTheme: Theme = {
  id: 'main', name: 'Gang Award', logo: '', favicon: '', banner: '/assets/gang-hero.webp', background: '',
  base: '#100e17', surface: '#1a1626', foreground: '#faf7ff', accent: '#eaff55', font: 'Unbounded',
  heroTitle: 'GANG\nAWARD', heroSubtitle: 'Голосуй за лучшие банды и яркие РП-моменты сезона.',
  heroLabel: 'ОДРП · Garry’s Mod', categoriesLabel: 'Выбор сообщества',
  categoriesTitle: 'Номинации', categoryButton: 'Все номинации', topics: 'БАНДЫ · ОДРП · GARRY’S MOD',
  siteDescription: 'Gang Award — голосование за лучшие банды ОДРП в Garry’s Mod.',
  nomineesHeading: 'Кандидаты', voteButton: 'Сохранить выбор',
  button: { title: 'Смотреть номинации', url: '/nominations' },
  nav: [{ title: 'Главная', url: '/' }, { title: 'Номинации', url: '/nominations' }, { title: 'Правила', url: '/p/rules' }, { title: 'Итоги', url: '/results' }],
  footer: 'Gang Award — премия сообщества ОДРП в Garry’s Mod.', contact: '', socials: [],
  audioUrl: '', audioTitle: 'Радио Gang Award', audioLoop: false, buttonSoundUrl: '', buttonSound: 'switch',
  featureEnabled: false, featureType: 'gif', featureTitle: '', featureUrl: '', featurePoster: '',
  featureStartsAt: null, featureEndsAt: null, featureLoop: true,
};
export const defaultRules: Page = {
  id: 'rules', title: 'Правила премии', blocks: [{
    id: 'intro', type: 'text', hidden: false, title: '', image: '', url: '', targetId: '',
    body: 'Войди через Discord и выбери участников в открытых номинациях. Лимит голосов и возможность изменить выбор указаны в каждой номинации. Итоги открываются после завершения голосования.',
  }],
};
export type Document<T> = Row & { draft: T; published: T | null; revision: number };
export type Version<T = Page | Theme> = Row & { value: T; at: number; by: string; action: string };
export type SiteSettings = Row & { disabled: boolean; pollSeconds: number };
const defaultSettings: SiteSettings = { id: 'site', scope: '', disabled: false, pollSeconds: 0 };
export const settings = async (tx: Transaction) => await tx.get<SiteSettings>('settings', 'site') ?? defaultSettings;
export const getPeriod = async (tx: Transaction) => await tx.get<Period>('voting_periods', 'main') ?? emptyPeriod;
export const getTheme = async (tx: Transaction): Promise<Document<Theme>> => {
  const saved = await tx.get<Document<Theme>>('theme_settings', 'main');
  if (!saved) return { id: 'main', scope: '', draft: defaultTheme, published: defaultTheme, revision: 0 };
  return { ...saved, draft: { ...defaultTheme, ...saved.draft }, published: saved.published && { ...defaultTheme, ...saved.published } };
};

export function phase(period: Period, now: number, nomination?: Nomination): 'ended' | 'paused' | 'pending' | 'open' {
  const starts = dated(period.startsAt);
  const ends = dated(period.endsAt);
  if (period.status === 'ended' || (ends !== null && now >= ends)) return 'ended';
  const localStart = dated(nomination?.startsAt ?? null);
  const localEnd = dated(nomination?.endsAt ?? null);
  if (localEnd !== null && now >= localEnd) return 'ended';
  if (period.status === 'paused' || nomination?.voting === 'closed') return 'paused';
  if (starts === null || ends === null || now < Math.max(starts, localStart ?? starts)) return 'pending';
  return 'open';
}

export async function audit(tx: Transaction, actor: string, action: string, target: string, before?: unknown, after?: unknown) {
  await tx.put<Audit>('audit_logs', { id: randomUUID(), scope: action, by: actor, action, target, at: Date.now(), before, after });
}
const voteId = (userId: string, nominationId: string) => `${nominationId}:${userId}`;
const tallyId = (nominationId: string, memberId: string) => `${nominationId}:${memberId}`;
export async function ownVote(tx: Transaction, userId: string, nominationId: string) {
  const vote = await tx.get<Vote>('votes', voteId(userId, nominationId));
  return { memberIds: vote?.memberIds ?? [], revision: vote?.revision ?? 0 };
}

export async function saveVote(store: Store, userId: string, nominationId: string, input: unknown, clock = Date.now) {
  const ballot = m.ballot.parse(input);
  return store.run(async tx => {
    const currentPeriod = await getPeriod(tx);
    const nomination = required(await tx.get<Nomination>('nominations', nominationId));
    const category = await tx.get<Category>('categories', nomination.categoryId);
    if ((await settings(tx)).disabled) fail(503, 'Голосование временно недоступно');
    if (nomination.status !== 'visible' || category?.status !== 'visible') fail(404, 'Номинация недоступна');
    const now = clock();
    if (phase(currentPeriod, now, nomination) !== 'open') fail(409, 'Голосование закрыто');
    if (ballot.memberIds.length > nomination.limit) fail(422, 'Превышен лимит голосов');
    const id = voteId(userId, nominationId);
    const old = await tx.get<Vote>('votes', id);
    const before = old?.memberIds ?? [];
    const revision = old?.revision ?? 0;
    const sameChoice = before.length === ballot.memberIds.length && before.every(member => ballot.memberIds.includes(member));
    if (sameChoice && (revision === ballot.revision || revision === ballot.revision + 1)) return { memberIds: before, revision };
    if (revision !== ballot.revision) fail(409, 'Выбор уже изменился. Обновите страницу');
    if (old?.memberIds.length && !nomination.canChange) fail(409, 'Изменение голоса запрещено');
    for (const id of ballot.memberIds) {
      const row = await tx.get<Member>('nomination_members', id);
      if (row?.nominationId !== nominationId || row.status !== 'visible') fail(422, 'Участник недоступен');
    }
    for (const memberId of new Set([...before, ...ballot.memberIds])) {
      const delta = Number(ballot.memberIds.includes(memberId)) - Number(before.includes(memberId));
      if (!delta) continue;
      const id = tallyId(nominationId, memberId);
      const current = await tx.get<Tally>('tallies', id);
      const count = (current?.count ?? 0) + delta;
      if (count < 0) throw new Error('Invalid tally');
      await tx.put<Tally>('tallies', { id, scope: nominationId, count });
    }
    const saved = { id, scope: nominationId, userId, memberIds: ballot.memberIds, at: now, revision: revision + 1 };
    await tx.put<Vote>('votes', saved);
    await tx.put<VoteEvent>('vote_events', { id: `${id}:${saved.revision}`, scope: nominationId, userId, from: before, to: saved.memberIds, at: now, revision: saved.revision });
    return { memberIds: saved.memberIds, revision: saved.revision };
  });
}
export async function catalog(tx: Transaction) {
  const [categories, nominations, nominees, members] = await Promise.all([
    tx.list<Category>('categories'), tx.list<Nomination>('nominations'),
    tx.list<Nominee>('nominees'), tx.list<Member>('nomination_members'),
  ]);
  return { categories: categories.sort(byOrder), nominations: nominations.sort(byOrder), nominees, members: members.sort(byOrder) };
}
export async function currentResults(tx: Transaction, publicOnly = false): Promise<Result[]> {
  const { categories, nominations, nominees, members } = await catalog(tx);
  const tallies = new Map((await tx.list<Tally>('tallies')).map(row => [row.id, row.count]));
  const names = new Map(nominees.map(row => [row.id, row.title]));
  return nominations.filter(n => !publicOnly || n.status === 'visible' && categories.some(c => c.id === n.categoryId && c.status === 'visible')).map(n => {
    const ranked = members.filter(row => row.nominationId === n.id && (row.status === 'visible' || (!publicOnly && row.status === 'hidden'))).map(row => ({
      memberId: row.id, nominee: names.get(row.nomineeId) ?? row.nomineeId, count: tallies.get(tallyId(n.id, row.id)) ?? 0,
    })).sort((a, b) => b.count - a.count || a.nominee.localeCompare(b.nominee, 'ru'));
    const total = ranked.reduce((sum, item) => sum + item.count, 0);
    let place = 0;
    const entries = ranked.map((item, index) => {
      if (index === 0 || ranked[index - 1].count !== item.count) place = index + 1;
      return { ...item, percent: total ? Math.round(item.count / total * 1000) / 10 : 0, place: item.count ? place : 0 };
    });
    return { nominationId: n.id, title: n.title, entries, total };
  });
}
export async function finalize(tx: Transaction, period: Period, now: number) {
  const existing = await tx.get<Snapshot>('results', 'main');
  if (existing || phase(period, now) !== 'ended') return existing;
  const snapshot: Snapshot = {
    id: 'main', scope: '', finalizedAt: now, publishedAt: period.publication === 'auto' ? now : null,
    results: await currentResults(tx, true),
  };
  await tx.put('results', snapshot);
  await audit(tx, 'system', 'results.finalized', 'main', undefined, { finalizedAt: now, publication: period.publication });
  return snapshot;
}
const starterCategories: Category[] = [
  { id: 'gangs', scope: '', title: 'Банды', description: 'Команды, которые запомнились сообществу.', image: '', order: 0, status: 'visible' },
  { id: 'roleplay', scope: '', title: 'Ролевая игра', description: 'Сцены и события, запомнившиеся в этом сезоне.', image: '', order: 1, status: 'visible' },
];
const starterNominations = [
  ['best-gang', 'gangs', 'Лучшая банда', 0],
  ['breakthrough', 'gangs', 'Прорыв сезона', 1],
  ['best-crew', 'gangs', 'Лучший состав', 2],
  ['best-event', 'roleplay', 'РП-событие сезона', 0],
  ['best-scene', 'roleplay', 'Лучшая РП-сцена', 1],
] as const;
const gangEdition = { id: 'gang-award-edition', scope: '' };
const originalBrand = {
  name: 'SLAY AWARD', banner: '/assets/hero.webp', base: '#100b0e', surface: '#1b1218', foreground: '#fff7f9',
  heroTitle: 'SLAY\nAWARD', heroSubtitle: 'Выбирай людей, игры и моменты,\nкоторые сделали этот год.',
  heroLabel: 'Премия интернет-культуры', topics: 'СТРИМЕРЫ · ИГРЫ · ИНТЕРНЕТ-КУЛЬТУРА',
  footer: 'Независимая пародийная премия интернет-культуры.',
} satisfies Partial<Theme>;

async function updateStarterEdition(tx: Transaction) {
  const saved = await tx.get<Document<Theme>>('theme_settings', 'main');
  if (saved) {
    const updateTheme = (value: Theme) => {
      const updated = { ...defaultTheme, ...value };
      for (const key of Object.keys(originalBrand) as (keyof typeof originalBrand)[]) {
        if (value[key] === originalBrand[key]) updated[key] = defaultTheme[key];
      }
      return updated;
    };
    await tx.put('theme_settings', { ...saved, draft: updateTheme(saved.draft), published: saved.published && updateTheme(saved.published) });
  }

  const period = await getPeriod(tx);
  if (!period.startsAt && !period.endsAt && period.status === 'scheduled' && !(await tx.list('nomination_members')).length) {
    const oldCategories = [
      ['streamers', 'Стримеры', 'Люди, ради которых мы открывали трансляции.', '/assets/streamers.webp'],
      ['games', 'Игры', 'Игры и моменты, которые остались с нами.', '/assets/games.webp'],
    ] as const;
    const updatedCategories = new Set<string>();
    for (const [index, [id, title, description, image]] of oldCategories.entries()) {
      const row = await tx.get<Category>('categories', id);
      if (row?.title !== title || row.description !== description || row.image !== image) continue;
      const starter = starterCategories[index];
      await tx.put('categories', { ...row, title: starter.title, description: starter.description, image: starter.image });
      updatedCategories.add(id);
    }
    const oldNominations = [['streamer', 'Стример года'], ['breakthrough', 'Прорыв года'], ['stream', 'Лучший стрим'],
      ['game', 'Игра года'], ['moment', 'Лучший игровой момент']] as const;
    for (const [index, [id, title]] of oldNominations.entries()) {
      const row = await tx.get<Nomination>('nominations', id);
      if (row?.title === title && !row.description && !row.rules && updatedCategories.has(row.categoryId)) {
        await tx.put('nominations', { ...row, title: starterNominations[index][2] });
      }
    }
  }
  await tx.put('settings', gangEdition);
}

export async function bootstrap(store: Store) {
  await store.run(async tx => {
    if (await tx.get('settings', 'initialized')) {
      if (!await tx.get('settings', gangEdition.id)) await updateStarterEdition(tx);
      return;
    }
    await tx.put('settings', { id: 'initialized', scope: '' });
    await tx.put('settings', gangEdition);
    await tx.put('theme_settings', await getTheme(tx));
    await tx.put('voting_periods', emptyPeriod);
    await tx.put<Document<Page>>('pages', { id: 'rules', scope: '', draft: defaultRules, published: defaultRules, revision: 1 });
    await tx.put<Document<Page>>('pages', { id: 'home', scope: '', draft: { id: 'home', title: 'Главная', blocks: [] }, published: { id: 'home', title: 'Главная', blocks: [] }, revision: 1 });
    for (const category of starterCategories) await tx.put('categories', category);
    for (const [id, categoryId, title, order] of starterNominations) {
      await tx.put<Nomination>('nominations', { id, scope: categoryId, categoryId, title, order, description: '', rules: '', image: '', status: 'visible', startsAt: null, endsAt: null, limit: 1, canChange: false, voting: 'scheduled' });
    }
    for (const role of m.roles.filter(value => value !== 'owner')) await tx.put('roles', { id: role, scope: '' });
  });
}
export async function stats(tx: Transaction, now: number, range: '24h' | '7d' | '30d' = '24h', nominationId?: string) {
  const [users, votes, events, auditLog, data, period, site] = await Promise.all([
    tx.list<User>('users'), tx.list<Vote>('votes'), tx.list<VoteEvent>('vote_events'), tx.list<Audit>('audit_logs'),
    catalog(tx), getPeriod(tx), settings(tx),
  ]);
  const snapshot = await finalize(tx, period, now);
  const recent = events.sort((a, b) => b.at - a.at);
  const chartCount = range === '24h' ? 24 : range === '7d' ? 7 : 30;
  const chartWidth = range === '24h' ? 3600_000 : 24 * 3600_000;
  const chartEnd = Math.floor(now / chartWidth) * chartWidth;
  const chartStart = chartEnd - (chartCount - 1) * chartWidth;
  const buckets = new Map<number, number>(Array.from({ length: chartCount }, (_, index) => [chartStart + index * chartWidth, 0]));
  const userActivity = new Map<string, number>();
  for (const event of recent) {
    if ((!nominationId || event.scope === nominationId) && event.at >= chartStart && event.at < chartEnd + chartWidth) {
      const start = Math.floor(event.at / chartWidth) * chartWidth;
      buckets.set(start, (buckets.get(start) ?? 0) + 1);
    }
    if (event.revision > 1 && now - event.at < 60_000) userActivity.set(event.userId, (userActivity.get(event.userId) ?? 0) + 1);
  }
  const activeVotes = votes.filter(row => row.memberIds.length);
  return {
    counts: { users: users.length, voters: new Set(activeVotes.map(row => row.userId)).size, votes: activeVotes.reduce((sum, row) => sum + row.memberIds.length, 0), nominations: data.nominations.length, categories: data.categories.length },
    audit: auditLog.sort((a, b) => b.at - a.at).slice(0, 40),
    events: recent.slice(0, 150),
    activity: [...buckets.entries()].sort(([a], [b]) => a - b),
    activityRange: range,
    ballots: activeVotes.sort((a, b) => b.at - a.at).map(vote => ({
      nominationId: vote.scope, userId: vote.userId,
      userName: users.find(user => user.id === vote.userId)?.name ?? vote.userId,
      memberIds: vote.memberIds,
      members: vote.memberIds.map(id => data.members.find(member => member.id === id)?.nomineeId)
        .map(id => data.nominees.find(nominee => nominee.id === id)?.title ?? id ?? 'Удалённый участник'),
      at: vote.at, revision: vote.revision,
    })),
    suspicious: [...userActivity].filter(([, count]) => count >= 5).map(([userId, count]) => ({ userId, count })),
    results: snapshot?.results ?? await currentResults(tx),
    period, site, serverNow: now, status: phase(period, now), publishedAt: snapshot?.publishedAt ?? null,
    services: { api: 'ok', database: 'ok' },
  };
}

export async function clearVote(tx: Transaction, nominationId: string, userId: string, actor: string) {
  const period = await getPeriod(tx);
  if (period.status !== 'paused') fail(409, 'Для удаления голосов сначала поставьте общее голосование на паузу');
  if (phase(period, Date.now()) === 'ended' || await tx.get('results', 'main')) fail(409, 'Итоги уже зафиксированы');
  const id = voteId(userId, nominationId);
  const vote = required(await tx.get<Vote>('votes', id), 'Активный голос не найден');
  if (!vote.memberIds.length) fail(404, 'Активный голос не найден');
  const before = vote.memberIds;
  for (const memberId of before) {
    const key = tallyId(nominationId, memberId);
    const tally = await tx.get<Tally>('tallies', key);
    const count = (tally?.count ?? 0) - 1;
    if (count < 0) throw new Error('Invalid tally');
    await tx.put<Tally>('tallies', { id: key, scope: nominationId, count });
  }
  const saved = { ...vote, memberIds: [], at: Date.now(), revision: vote.revision + 1 };
  await tx.put<Vote>('votes', saved);
  await tx.put<VoteEvent>('vote_events', { id: `${id}:${saved.revision}`, scope: nominationId, userId, from: before, to: [], at: saved.at, revision: saved.revision });
  await audit(tx, actor, 'vote.removed', `${nominationId}:${userId}`, vote, saved);
  return { ok: true };
}

export async function deleteRecord(tx: Transaction, table: 'nominations' | 'nominees' | 'nomination_members', id: string, actor: string) {
  const period = await getPeriod(tx);
  if (period.status !== 'paused') fail(409, 'Поставьте общее голосование на паузу перед удалением');
  if (phase(period, Date.now()) === 'ended' || await tx.get('results', 'main')) fail(409, 'Итоги зафиксированы, удаление недоступно');
  const before = required(await tx.get(table, id));
  if (table === 'nomination_members') {
    const row = before as Member;
    const tally = await tx.get<Tally>('tallies', tallyId(row.nominationId, id));
    if (tally?.count) fail(409, 'Сначала удалите голоса за этого участника');
    await tx.remove(table, id);
  } else if (table === 'nominees') {
    const references = (await tx.list<Member>('nomination_members')).filter(row => row.nomineeId === id);
    if (references.length) fail(409, 'Сначала удалите участника из всех номинаций');
    await tx.remove(table, id);
  } else {
    const nomination = before as Nomination;
    const activeVotes = (await tx.list<Vote>('votes', id)).filter(vote => vote.memberIds.length);
    if (activeVotes.length) fail(409, 'Сначала удалите голоса этой номинации');
    const memberships = await tx.list<Member>('nomination_members', id);
    for (const member of memberships) await tx.remove('nomination_members', member.id);
    for (const vote of await tx.list<Vote>('votes', id)) await tx.remove('votes', vote.id);
    for (const tally of await tx.list<Tally>('tallies', id)) await tx.remove('tallies', tally.id);
    await tx.remove(table, id);
    await audit(tx, actor, 'delete.nominations', id, { nomination, removedMemberships: memberships.length }, undefined);
    return { ok: true };
  }
  await audit(tx, actor, `delete.${table}`, id, before, undefined);
  return { ok: true };
}

export function assertSchedule(startsAt: string | null, endsAt: string | null) {
  if (startsAt && endsAt && Date.parse(startsAt) >= Date.parse(endsAt)) fail(422, 'Окончание должно быть позже начала');
}
export type EditableTable = 'categories' | 'nominations' | 'nominees' | 'nomination_members' | 'announcements';
export const editable = {
  categories: m.category, nominations: m.nomination, nominees: m.nominee, nomination_members: m.member, announcements: m.announcement,
};
export async function editRecord(tx: Transaction, table: EditableTable, input: unknown, actor: m.Identity, confirmed: boolean) {
  const value = editable[table].parse(input);
  const old = await tx.get(table, value.id);
  if (actor.role === 'moderator' && (table !== 'announcements' && (table !== 'nominees' || !old))) fail(403, 'Недостаточно прав');
  let scope = '';
  let next = { ...value, scope };
  let consequential = false;
  const rank: Record<m.Role, number> = { user: 0, moderator: 1, admin1: 1, admin2: 2, admin: 3, admin3: 3, admin4: 4, admin5: 5, owner: 6 };
  if (['categories', 'nominations', 'nomination_members'].includes(table) && rank[actor.role] < 2) fail(403, 'Для этого раздела нужен ранг администратора 2 или выше');
  const period = await getPeriod(tx);
  const now = Date.now();
  const frozen = phase(period, now) === 'ended';
  if (table === 'categories') {
    const previous = old as Category | undefined;
    consequential = !!previous && previous.status !== (value as Category).status;
  }
  if (table === 'nominations') {
    const nomination = value as Nomination;
    required(await tx.get('categories', nomination.categoryId), 'Категория отсутствует');
    assertSchedule(nomination.startsAt, nomination.endsAt);
    scope = nomination.categoryId;
    const previous = old as Nomination | undefined;
    if (previous) {
      const votingBegan = (dated(previous.startsAt ?? period.startsAt) ?? Infinity) <= now;
      consequential = previous.status !== nomination.status || previous.categoryId !== nomination.categoryId ||
        votingBegan && (['limit', 'canChange', 'voting', 'startsAt', 'endsAt', 'rules'] as const).some(key => previous[key] !== nomination[key]);
    }
  }
  if (table === 'nominees') {
    const previous = old as Nominee | undefined;
    if (previous && previous.title !== (value as Nominee).title) {
      const members = (await tx.list<Member>('nomination_members')).filter(row => row.nomineeId === previous.id);
      for (const row of members) {
        const tally = await tx.get<Tally>('tallies', tallyId(row.nominationId, row.id));
        if (tally?.count) { consequential = true; break; }
      }
    }
  }
  if (table === 'nomination_members') {
    const member = value as Member;
    required(await tx.get('nominations', member.nominationId), 'Номинация отсутствует');
    required(await tx.get('nominees', member.nomineeId), 'Участник отсутствует');
    const previous = old as Member | undefined;
    if (previous && previous.nomineeId !== member.nomineeId) fail(422, 'Для другого участника создайте запись участия');
    const duplicate = (await tx.list<Member>(table, member.nominationId)).some(row => row.id !== member.id && row.nomineeId === member.nomineeId);
    if (duplicate) fail(409, 'Участник уже добавлен в эту номинацию');
    scope = member.nominationId;
    next = { ...member, image: member.image ?? previous?.image ?? '', scope };
    consequential = !!previous && (previous.nominationId !== member.nominationId || previous.status !== member.status);
    if (previous && previous.nominationId !== member.nominationId) {
      if (frozen) fail(409, 'Итоги зафиксированы');
      if (!confirmed) fail(409, 'Подтвердите перенос. Старые голоса останутся в прежней номинации');
      const affected = (await tx.get<Tally>('tallies', tallyId(previous.nominationId, previous.id)))?.count ?? 0;
      const historical = (await tx.list<VoteEvent>('vote_events', previous.nominationId)).some(event => event.from.includes(previous.id) || event.to.includes(previous.id));
      if (affected || historical) {
        await tx.put<Member>(table, { ...previous, status: 'archived' });
        next = { ...next, id: randomUUID(), scope };
      }
    }
  }
  if (table === 'announcements') {
    const note = value as m.Announcement;
    const target = { category: 'categories', nomination: 'nominations', nominee: 'nominees' } as const;
    if (note.placement in target) required(await tx.get(target[note.placement as keyof typeof target], note.targetId), 'Место публикации отсутствует');
    scope = `${note.placement}:${note.targetId}`;
  }
  if (consequential && actor.role === 'moderator') fail(403, 'Изменение влияет на итоги и требует прав администратора');
  if (consequential && rank[actor.role] < 3) fail(403, 'Изменение влияет на итоги и доступно с ранга администратора 3');
  if (consequential && frozen) fail(409, 'Итоги зафиксированы');
  if (consequential && !confirmed) fail(409, 'Изменение влияет на голосование или результаты. Подтвердите действие');
  next.scope = scope;
  await tx.put(table, next);
  await audit(tx, actor.user.id, `edit.${table}`, next.id, old, next);
  return next;
}
export async function editDocument(tx: Transaction, kind: 'theme' | 'page', input: { value: unknown; revision: number; action: 'draft' | 'publish' }, user: string) {
  const data = (kind === 'theme' ? m.theme : m.page).parse(input.value);
  const table = kind === 'theme' ? 'theme_settings' : 'pages';
  const old = kind === 'theme' ? await getTheme(tx) : await tx.get<Document<Page>>(table, data.id);
  if (input.revision !== (old?.revision ?? 0)) fail(409, 'Черновик уже изменён. Обновите редактор');
  const scope = `${kind}:${data.id}`;
  const doc = { id: data.id, scope, revision: input.revision + 1, draft: data, published: input.action === 'publish' ? data : old?.published ?? null };
  if (kind === 'page') {
    const page = data as Page;
    const previous = await tx.list<Row>('page_blocks', page.id);
    for (const row of previous) if (!page.blocks.some(block => row.id === `${page.id}:${block.id}`)) await tx.remove('page_blocks', row.id);
    for (const [order, block] of page.blocks.entries()) await tx.put('page_blocks', { id: `${page.id}:${block.id}`, scope: page.id, settings: block, order });
  }
  await tx.put(table, doc);
  await tx.put<Version>('content_versions', { id: randomUUID(), scope, value: data, at: Date.now(), by: user, action: input.action });
  await audit(tx, user, `content.${input.action}`, scope, undefined, { revision: doc.revision });
  return doc;
}

export async function createSuggestion(tx: Transaction, input: { id: string; userId: string; title: string; kind: 'nomination' | 'participant' | 'other'; details: string }) {
  const now = Date.now();
  const suggestion = { ...input, scope: input.userId, status: 'На рассмотрении', closed: false, createdAt: now, updatedAt: now };
  await tx.put('suggestions', suggestion);
  await tx.put('suggestion_messages', { id: randomUUID(), scope: suggestion.id, suggestionId: suggestion.id, userId: input.userId, role: 'user', body: input.details, at: now });
  return suggestion;
}

export async function postSuggestionMessage(tx: Transaction, suggestionId: string, userId: string, role: m.Role, body: string) {
  const suggestion = required(await tx.get<m.Suggestion>('suggestions', suggestionId));
  const canModerate = role !== 'user';
  if (!canModerate && suggestion.userId !== userId) fail(404, 'Предложение не найдено');
  if (suggestion.closed) fail(409, 'Обсуждение закрыто');
  const now = Date.now();
  const message = { id: randomUUID(), scope: suggestionId, suggestionId, userId, role, body, at: now };
  await tx.put<m.SuggestionMessage>('suggestion_messages', message);
  await tx.put<m.Suggestion>('suggestions', { ...suggestion, updatedAt: now });
  return message;
}
