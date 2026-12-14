import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Row, Store, Table } from '../../database/schema.ts';
import type { Config } from './auth.ts';
import { cookie, csrf, finishLogin, identity, permit, rate, sameOrigin, startLogin } from './auth.ts';
import { announce, publicCatalog } from './public.ts';
import * as m from './model.ts';
import type { AdminStats } from './types.ts';
import {
  assertSchedule, audit, catalog, clearVote, createSuggestion, dated, deleteRecord, editable, editDocument, editRecord, fail, finalize,
  getPeriod, getTheme, HttpError, ownVote, phase, postSuggestionMessage, required, saveVote, settings, stats,
} from './service.ts';
import type { Document, EditableTable, SiteSettings, Version } from './service.ts';

const json = (body: unknown, headers: HeadersInit = {}, status = 200) => Response.json(body, { headers, status });
function protect(response: Response) {
  if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'same-origin');
  return response;
}
export async function body(request: Request, max = 500_000): Promise<unknown> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) fail(415, 'Требуется JSON');
  if (Number(request.headers.get('Content-Length') ?? 0) > max) fail(413, 'Превышен размер запроса');
  const reader = request.body?.getReader();
  if (!reader) return fail(400, 'Запрос пуст');
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel(); fail(413, 'Превышен размер запроса'); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return fail(400, 'Некорректный JSON'); }
}
const mediaInput = z.object({ name: z.string().min(1).max(120), content: z.string().max(2_750_000).regex(/^[A-Za-z0-9+/]+={0,2}$/) });
type Media = Row & { name: string; content: string; mime: string };
const documentChange = z.object({ value: z.unknown(), revision: z.number().int().nonnegative(), action: z.enum(['draft', 'publish']) });
const definition = z.object({ value: z.unknown(), confirmed: z.boolean().default(false) });
const siteInput = z.object({ disabled: z.boolean(), pollSeconds: z.number().int().min(0).max(3600).refine(n => n === 0 || n >= 60) });
const csvField = (value: string | number) => '"' + String(value).replace(/^[\t\r\n =+@-]/, first => "'" + first).replaceAll('"', '""') + '"';
function csv(report: AdminStats) {
  const rows = [['Номинация', 'Участник', 'Голоса', 'Процент', 'Место'], ...report.results.flatMap(n => n.entries.map(e => [n.title, e.nominee, e.count, e.percent, e.place || '']))];
  return new Response('\uFEFF' + rows.map(row => row.map(csvField).join(',')).join('\r\n'), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="slay-results.csv"' } });
}

export function makeApi(store: Store, cfg: Config, external = fetch) {
  async function route(request: Request, ip: string) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, '');
    const method = request.method;
    const write = !['GET', 'HEAD'].includes(method);
    if (write) sameOrigin(request, cfg);

    if (path === '/api/auth/start' && method === 'POST') {
      const result = await startLogin(store, cfg, await body(request, 12_000), ip, external);
      return json({ url: result.url }, { 'Set-Cookie': result.cookie });
    }
    if (path === '/api/auth/callback' && method === 'GET') return finishLogin(store, request, cfg, external);

    if (path.startsWith('/api/admin/')) {
      const actor = permit(await store.run(tx => identity(tx, request, cfg)), 'moderator');
      if (write) csrf(request, actor);
      const operation = path.slice('/api/admin/'.length);
      if (operation === 'catalog' && method === 'GET') return json(await store.run(async tx => ({
        ...await catalog(tx), announcements: await tx.list<m.Announcement>('announcements'),
        pages: await tx.list<Document<m.Page>>('pages'), theme: await getTheme(tx),
      })));
      if (operation === 'suggestions' && method === 'GET') {
        permit(actor, 'moderator');
        return json(await store.run(async tx => (await tx.list<m.Suggestion>('suggestions')).sort((a, b) => b.updatedAt - a.updatedAt)));
      }
      const suggestionAdmin = operation.match(/^suggestions\/([a-z0-9][a-z0-9_-]{0,79})$/);
      if (suggestionAdmin && method === 'PATCH') {
        permit(actor, 'admin');
        const input = z.object({ status: z.string().trim().min(1).max(40), closed: z.boolean() }).parse(await body(request));
        return json(await store.run(async tx => {
          const previous = required(await tx.get<m.Suggestion>('suggestions', suggestionAdmin[1]));
          const updated = { ...previous, ...input, updatedAt: Date.now() };
          await tx.put('suggestions', updated);
          await audit(tx, actor.user.id, 'suggestion.status', updated.id, previous, updated);
          return updated;
        }));
      }
      if (operation === 'stats' && method === 'GET' || operation === 'results.csv' && method === 'GET') {
        permit(actor, 'admin');
        await rate(store, actor.user.id, 'stats', 15, 60);
        const range = z.enum(['24h', '7d', '30d']).catch('24h').parse(url.searchParams.get('range') ?? '24h');
        const nominationId = url.searchParams.get('nomination') || undefined;
        const data = await store.run(tx => stats(tx, Date.now(), range, nominationId));
        return operation.endsWith('.csv') ? csv(data) : json(data);
      }
      if (operation === 'votes' && method === 'DELETE') {
        permit(actor, 'admin');
        const input = z.object({ nominationId: m.key, userId: z.string().regex(/^\d{16,22}$/) }).parse(await body(request));
        return json(await store.run(tx => clearVote(tx, input.nominationId, input.userId, actor.user.id)));
      }
      const deleteMatch = operation.match(/^records\/(nominations|nominees|nomination_members)\/([a-z0-9][a-z0-9_-]{0,79})$/);
      if (deleteMatch && method === 'DELETE') {
        permit(actor, 'admin');
        return json(await store.run(tx => deleteRecord(tx, deleteMatch[1] as 'nominations' | 'nominees' | 'nomination_members', deleteMatch[2], actor.user.id)));
      }
      if (operation === 'users' && method === 'GET') {
        permit(actor, 'admin5');
        return json(await store.run(async tx => {
          const assigned = new Map((await tx.list<Row & { role: m.Role }>('user_roles')).map(row => [row.id, row.role]));
          return (await tx.list<m.User>('users')).map(user => ({ user, role: user.id === cfg.ownerId ? 'owner' : assigned.get(user.id) ?? 'user' }));
        }));
      }
      if (operation === 'role' && method === 'PUT') {
        permit(actor, 'admin5');
        const input = z.object({ id: z.string().regex(/^\d{16,22}$/), role: z.enum(m.roles.filter(role => role !== 'owner') as [Exclude<m.Role, 'owner'>, ...Exclude<m.Role, 'owner'>[]]) }).parse(await body(request));
        if (input.id === cfg.ownerId) fail(422, 'Владелец задаётся конфигурацией');
        const roleLevel: Record<m.Role, number> = { user: 0, moderator: 1, admin1: 1, admin2: 2, admin: 3, admin3: 3, admin4: 4, admin5: 5, owner: 6 };
        if (actor.role !== 'owner' && roleLevel[input.role] >= roleLevel[actor.role]) fail(403, 'Можно назначить только ранг ниже своего');
        return json(await store.run(async tx => {
          required(await tx.get('users', input.id));
          const old = await tx.get('user_roles', input.id);
          await tx.put('user_roles', { id: input.id, scope: input.role, role: input.role });
          await audit(tx, actor.user.id, 'role.set', input.id, old, input.role);
          return { ok: true };
        }));
      }
      if (operation === 'records/order' && method === 'PUT') {
        permit(actor, 'admin');
        const input = z.object({ table: z.enum(['categories', 'nominations', 'nomination_members']), ids: z.array(m.key).max(500) }).parse(await body(request));
        if (new Set(input.ids).size !== input.ids.length) fail(422, 'Повторяющиеся записи');
        return json(await store.run(async tx => {
          for (const [order, id] of input.ids.entries()) {
            const row = required(await tx.get<Row & { order: number }>(input.table, id));
            await tx.put(input.table, { ...row, order });
          }
          await audit(tx, actor.user.id, 'order.set', input.table, undefined, input.ids);
          return { ok: true };
        }));
      }
      if (operation.startsWith('records/') && method === 'PUT') {
        const table = operation.split('/')[1] as EditableTable;
        if (!Object.hasOwn(editable, table)) fail(404, 'Раздел не найден');
        const input = definition.parse(await body(request));
        return json(await store.run(tx => editRecord(tx, table, input.value, actor, input.confirmed)));
      }
      if (operation === 'period' && method === 'PUT') {
        permit(actor, 'admin');
        const input = m.period.parse(await body(request));
        assertSchedule(input.startsAt, input.endsAt);
        if (input.status !== 'ended' && (!!input.startsAt !== !!input.endsAt)) fail(422, 'Укажите начало и конец голосования');
        return json(await store.run(async tx => {
          const old = await getPeriod(tx);
          const now = Date.now();
          if (phase(old, now) === 'ended' || await tx.get('results', 'main')) fail(409, 'Голосование завершено, сроки зафиксированы');
          if (input.status !== 'ended' && input.endsAt !== null && (dated(input.endsAt) ?? Infinity) <= now) fail(422, 'Для завершения выберите действие «Завершить»');
          const next = { ...input, scope: '' };
          await tx.put('voting_periods', next);
          await audit(tx, actor.user.id, 'period.set', 'main', old, next);
          await finalize(tx, next, now);
          return { ok: true };
        }));
      }
      if (operation === 'results/publish' && method === 'POST') {
        permit(actor, 'admin');
        return json(await store.run(async tx => {
          const snapshot = await finalize(tx, await getPeriod(tx), Date.now());
          if (!snapshot) return fail(409, 'Голосование ещё не завершено');
          if (snapshot.publishedAt === null) {
            await tx.put('results', { ...snapshot, publishedAt: Date.now() });
            await audit(tx, actor.user.id, 'results.published', 'main');
          }
          return { ok: true };
        }));
      }
      if (operation === 'site' && method === 'PUT') {
        permit(actor, 'admin4');
        const input = siteInput.parse(await body(request));
        return json(await store.run(async tx => {
          const old = await settings(tx);
          await tx.put<SiteSettings>('settings', { id: 'site', scope: '', ...input });
          await audit(tx, actor.user.id, 'site.set', 'site', old, input);
          return { ok: true };
        }));
      }
      if (operation === 'media' && method === 'POST') {
        await rate(store, actor.user.id, 'media', 15, 60);
        const input = mediaInput.parse(await body(request, 2_900_000));
        const data = Buffer.from(input.content, 'base64');
        const isWebp = data.length >= 20 && data.toString('ascii', 0, 4) === 'RIFF' && data.readUInt32LE(4) === data.length - 8 &&
          data.toString('ascii', 8, 12) === 'WEBP' && ['VP8X', 'VP8L', 'VP8 '].includes(data.toString('ascii', 12, 16)) && data.length <= 285_000;
        const hasId3 = data.length > 4 && data.toString('ascii', 0, 3) === 'ID3';
        const hasMpegFrame = data.length > 2 && data[0] === 0xff && (data[1] & 0xe0) === 0xe0;
        const isMp3 = data.length >= 1000 && data.length <= 2_000_000 && (hasId3 || hasMpegFrame);
        if (!isWebp && !isMp3) fail(422, 'Загрузите WebP до 285 КБ или MP3 до 2 МБ');
        const id = randomUUID();
        await store.run(async tx => {
          await tx.put<Media>('media', { id, scope: '', name: input.name, content: input.content, mime: isMp3 ? 'audio/mpeg' : 'image/webp' });
          await audit(tx, actor.user.id, 'media.upload', id);
        });
        return json({ url: `/api/media/${id}` });
      }
      if (['theme', 'page'].includes(operation) && method === 'PUT') {
        permit(actor, 'admin4');
        const input = documentChange.parse(await body(request));
        return json(await store.run(tx => editDocument(tx, operation === 'theme' ? 'theme' : 'page', input, actor.user.id)));
      }
      if (operation === 'history' && method === 'GET') {
        permit(actor, 'admin');
        const scope = z.string().regex(/^(theme|page):[a-z0-9_-]+$/).max(90).parse(url.searchParams.get('scope'));
        return json(await store.run(async tx => (await tx.list<Version>('content_versions', scope)).sort((a, b) => b.at - a.at).slice(0, 40)));
      }
      if (operation === 'history/restore' && method === 'POST') {
        permit(actor, 'admin');
        const input = z.object({ id: m.key, revision: z.number().int().nonnegative() }).parse(await body(request));
        return json(await store.run(async tx => {
          const entry = required(await tx.get<Version>('content_versions', input.id));
          const out = await editDocument(tx, entry.scope.startsWith('theme:') ? 'theme' : 'page', { action: 'draft', revision: input.revision, value: entry.value }, actor.user.id);
          await audit(tx, actor.user.id, 'content.restore', entry.scope, undefined, { version: entry.id });
          return out;
        }));
      }
      return fail(404, 'Раздел не найден');
    }

    if (path === '/api/suggestions' && method === 'GET') {
      const actor = permit(await store.run(tx => identity(tx, request, cfg)), 'user');
      return json(await store.run(async tx => (await tx.list<m.Suggestion>('suggestions', actor.user.id)).sort((a, b) => b.updatedAt - a.updatedAt)));
    }
    if (path === '/api/suggestions' && method === 'POST') {
      const actor = permit(await store.run(tx => identity(tx, request, cfg)), 'user');
      csrf(request, actor);
      await rate(store, actor.user.id, 'suggestions-v2', 10, 3600, 'Достигнут лимит: не более 10 предложений в час. Попробуйте позже.');
      const input = z.object({ title: z.string().trim().min(3).max(120), kind: z.enum(['nomination', 'participant', 'other']), details: z.string().trim().min(10).max(4000) }).parse(await body(request));
      return json(await store.run(tx => createSuggestion(tx, { id: randomUUID(), userId: actor.user.id, ...input })), {}, 201);
    }
    const suggestionChat = path.match(/^\/api\/suggestions\/([a-z0-9][a-z0-9_-]{0,79})\/messages$/);
    if (suggestionChat && ['GET', 'POST'].includes(method)) {
      const actor = permit(await store.run(tx => identity(tx, request, cfg)), 'user');
      if (method === 'POST') csrf(request, actor);
      if (method === 'POST') {
        await rate(store, actor.user.id, 'suggestion-messages', 20, 600);
        const input = z.object({ body: z.string().trim().min(1).max(3000) }).parse(await body(request));
        return json(await store.run(tx => postSuggestionMessage(tx, suggestionChat[1], actor.user.id, actor.role, input.body)), {}, 201);
      }
      return json(await store.run(async tx => {
        const suggestion = required(await tx.get<m.Suggestion>('suggestions', suggestionChat[1]));
        if (actor.role === 'user' && suggestion.userId !== actor.user.id) fail(404, 'Предложение не найдено');
        return (await tx.list<m.SuggestionMessage>('suggestion_messages', suggestion.id)).sort((a, b) => a.at - b.at);
      }));
    }

    if (path === '/api/me' && method === 'GET') {
      const current = await store.run(tx => identity(tx, request, cfg));
      return json({ profile: current ? { user: current.user, role: current.role, csrf: current.csrf } : null,
        captchaSiteKey: cfg.captchaSiteKey, loginAvailable: !!(cfg.clientId && cfg.clientSecret) });
    }
    if (path === '/api/auth/logout' && method === 'POST') {
      const actor = permit(await store.run(tx => identity(tx, request, cfg)), 'user');
      csrf(request, actor);
      await store.run(tx => tx.remove('sessions', actor.sessionId));
      return json({ ok: true }, { 'Set-Cookie': cookie(cfg, 'session', '', 0) });
    }

    if (cfg.deploymentDisabled || (await store.run(settings)).disabled) fail(503, 'Публичный доступ временно приостановлен');

    if (path === '/api/site' && method === 'GET') return json(await store.run(async tx => {
      const now = Date.now();
      const p = await getPeriod(tx);
      const snapshot = await finalize(tx, p, now);
      const theme = (await getTheme(tx)).published;
      const pages = (await tx.list<Document<m.Page>>('pages')).flatMap(row => row.published ? [{ ...row.published, blocks: row.published.blocks.filter(block => !block.hidden) }] : []);
      const data = await publicCatalog(tx, p, now);
      const notes = (await announce(tx, now)).filter(note =>
        note.placement === 'global' ||
        note.placement === 'category' && data.categories.some(category => category.id === note.targetId) ||
        note.placement === 'nomination' && data.nominations.some(nomination => nomination.id === note.targetId) ||
        note.placement === 'nominee' && data.nominations.some(nomination => nomination.members.some(row => row.nominee.id === note.targetId)));
      return { theme, pages, ...data, announcements: notes, period: p, serverNow: now, status: phase(p, now), resultsPublished: !!snapshot?.publishedAt };
    }), { 'Cache-Control': 'public, max-age=10' });
    if (path === '/api/results' && method === 'GET') return json(await store.run(async tx => {
      const now = Date.now();
      const period = await getPeriod(tx);
      const snapshot = await finalize(tx, period, now);
      if (!snapshot?.publishedAt) return { published: false, status: phase(period, now) };
      return { published: true, finalizedAt: snapshot.finalizedAt, publishedAt: snapshot.publishedAt, results: snapshot.results,
        announcements: (await announce(tx, now)).filter(note => note.placement === 'results') };
    }));
    if (path.startsWith('/api/media/') && method === 'GET') {
      const id = m.key.parse(path.split('/').at(-1));
      const row = required(await store.run(tx => tx.get<Media>('media', id)));
      const headers = { 'Content-Type': row.mime, 'Cache-Control': 'public, max-age=86400, immutable', ETag: `"${id}"` };
      if (request.headers.get('if-none-match') === headers.ETag) return new Response(null, { status: 304, headers });
      return new Response(Uint8Array.from(Buffer.from(row.content, 'base64')), { headers });
    }
    if (path.startsWith('/api/vote/') && !path.slice('/api/vote/'.length).includes('/')) {
      const nomination = m.key.parse(path.split('/').at(-1));
      const actor = permit(await store.run(tx => identity(tx, request, cfg)), 'user');
      if (method === 'GET') return json(await store.run(tx => ownVote(tx, actor.user.id, nomination)));
      if (method === 'PUT') {
        csrf(request, actor);
        await rate(store, actor.user.id, 'vote', 12, 60);
        return json(await saveVote(store, actor.user.id, nomination, await body(request, 4000)));
      }
    }
    return fail(404, 'Запрос не найден');
  }

  return async (request: Request, ip = 'unknown') => {
    try { return protect(await route(request, ip)); }
    catch (error) {
      if (error instanceof HttpError) return protect(Response.json({ error: error.message }, { status: error.status }));
      if (error instanceof z.ZodError) return protect(Response.json({ error: error.issues.map(issue => [issue.path.join('.'), issue.message].filter(Boolean).join(' — ')).join(' / ') }, { status: 422 }));
      console.error('Ошибка API', error instanceof Error ? error.name : 'unknown');
      return protect(Response.json({ error: 'Ошибка сервера. Повторите позже' }, { status: 500 }));
    }
  };
}
