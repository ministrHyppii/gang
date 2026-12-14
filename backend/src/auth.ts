import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Row, Store, Transaction } from '../../database/schema.ts';
import { roles } from './model.ts';
import type { Identity, Role, User } from './model.ts';
import { fail, HttpError } from './service.ts';

export interface Config {
  origin: string;
  ownerId: string;
  clientId: string;
  clientSecret: string;
  captchaSiteKey: string;
  captchaSecret: string;
  secure: boolean;
  deploymentDisabled: boolean;
}
export type ConfigVariables = Partial<Record<'APP_ORIGIN' | 'APP_ENV' | 'PUBLIC_DISABLED' | 'OWNER_DISCORD_ID' | 'DISCORD_CLIENT_ID' | 'DISCORD_CLIENT_SECRET' | 'TURNSTILE_SITE_KEY' | 'TURNSTILE_SECRET_KEY', string>>;
export function config(env: ConfigVariables = process.env): Config {
  const origin = new URL(env.APP_ORIGIN || 'http://localhost:3000').origin;
  const secure = origin.startsWith('https:');
  if (env.APP_ENV === 'production' && (!env.APP_ORIGIN || !secure || !/^\d{16,22}$/.test(env.OWNER_DISCORD_ID ?? '') ||
      !env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET || !env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET_KEY)) {
    throw new Error('В production требуются HTTPS, Discord, OWNER_DISCORD_ID и Turnstile');
  }
  if (!!env.TURNSTILE_SITE_KEY !== !!env.TURNSTILE_SECRET_KEY) throw new Error('Задайте оба ключа Turnstile');
  return {
    origin, ownerId: env.OWNER_DISCORD_ID ?? '', clientId: env.DISCORD_CLIENT_ID ?? '', clientSecret: env.DISCORD_CLIENT_SECRET ?? '',
    captchaSiteKey: env.TURNSTILE_SITE_KEY ?? '', captchaSecret: env.TURNSTILE_SECRET_KEY ?? '', secure,
    deploymentDisabled: env.PUBLIC_DISABLED === 'true',
  };
}
export type Session = Row & { userId: string; csrf: string; expires: number };
type State = Row & { expires: number; returnTo: string };
export const token = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const cookieName = (config: Config, type: string) => `${config.secure ? '__Host-' : ''}slay_${type}`;
export function cookie(config: Config, type: string, value: string, age: number) {
  return `${cookieName(config, type)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${config.secure ? '; Secure' : ''}`;
}
function getCookie(request: Request, config: Config, type: string) {
  return request.headers.get('cookie')?.split(';').map(str => str.trim().split('=')).find(([name]) => name === cookieName(config, type))?.[1] ?? '';
}
export function sameOrigin(request: Request, config: Config) {
  if (request.headers.get('origin') !== config.origin) fail(403, 'Недопустимый источник запроса');
}
export async function identity(tx: Transaction, request: Request, config: Config): Promise<Identity | null> {
  const value = getCookie(request, config, 'session');
  if (!value) return null;
  const sessionId = digest(value);
  const session = await tx.get<Session>('sessions', sessionId);
  if (!session || session.scope !== 'session' || session.expires <= Date.now()) return null;
  const user = await tx.get<User>('users', session.userId);
  if (!user) return null;
  const assigned = await tx.get<Row & { role: Role }>('user_roles', user.id);
  const allowed = roles.includes(assigned?.role as Role) ? assigned!.role : 'user';
  return { user, role: user.id === config.ownerId ? 'owner' : allowed, csrf: session.csrf, sessionId };
}
export function csrf(request: Request, actor: Identity) {
  const candidate = Buffer.from(request.headers.get('x-csrf-token') ?? '');
  const expected = Buffer.from(actor.csrf);
  if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) fail(403, 'Запрос не прошёл проверку CSRF');
}
export function permit(actor: Identity | null, minimum: Role) {
  if (actor === null) return fail(401, 'Войдите через Discord');
  const levels: Record<Role, number> = { user: 0, moderator: 1, admin1: 1, admin2: 2, admin: 3, admin3: 3, admin4: 4, admin5: 5, owner: 6 };
  if (levels[actor.role] < levels[minimum]) fail(403, 'Недостаточно прав');
  return actor;
}

export async function rate(store: Store, identity: string, operation: string, max: number, windowSeconds: number, message = 'Слишком много запросов. Повторите позже') {
  const now = Date.now();
  const id = digest(`${operation}:${identity}`);
  const allowed = await store.run(async tx => {
    const current = await tx.get<Row & { hits: number; expires: number }>('rate_limits', id);
    const fresh = current && current.expires > now ? current : { id, scope: operation, hits: 0, expires: now + windowSeconds * 1000 };
    if (fresh.hits >= max) return false;
    await tx.put('rate_limits', { ...fresh, hits: fresh.hits + 1 });
    return true;
  });
  if (!allowed) fail(429, message);
}
const loginInput = z.object({ captcha: z.string().max(8000).default(''), returnTo: z.string().regex(/^\/(?!\/)[a-zA-Z0-9/_-]*$/).max(200).default('/') });
export async function startLogin(store: Store, cfg: Config, body: unknown, ip: string, external: typeof fetch) {
  if (!cfg.clientId || !cfg.clientSecret) fail(503, 'Вход через Discord пока не настроен');
  const input = loginInput.parse(body);
  await rate(store, ip, 'login', 8, 60);
  if (cfg.captchaSecret) {
    if (!input.captcha || input.captcha.length > 2048) fail(422, 'Пройдите проверку Turnstile');
    const form = new URLSearchParams({ secret: cfg.captchaSecret, response: input.captcha });
    if (ip !== 'unknown') form.set('remoteip', ip);
    const response = await external('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form, signal: AbortSignal.timeout(7000) });
    const check = response.ok ? await response.json() as { success?: boolean; hostname?: string; action?: string } : null;
    if (check?.success !== true || check.hostname !== new URL(cfg.origin).hostname || check.action !== 'discord_login') {
      fail(403, 'Проверка Turnstile не пройдена');
    }
  }
  const state = token();
  await store.run(tx => tx.put<State>('sessions', { id: digest(state), scope: 'oauth', expires: Date.now() + 600_000, returnTo: input.returnTo }));
  const query = new URLSearchParams({ client_id: cfg.clientId, response_type: 'code', scope: 'identify', redirect_uri: `${cfg.origin}/api/auth/callback`, state });
  return { url: `https://discord.com/oauth2/authorize?${query}`, cookie: cookie(cfg, 'oauth', state, 600) };
}
const discordUser = z.object({ id: z.string().regex(/^\d{16,22}$/), username: z.string().min(1).max(80), avatar: z.string().regex(/^(a_)?[0-9a-f]{32}$/).nullable() });
export async function finishLogin(store: Store, request: Request, cfg: Config, external: typeof fetch) {
  const requestUrl = new URL(request.url);
  const state = requestUrl.searchParams.get('state') ?? '';
  const code = requestUrl.searchParams.get('code') ?? '';
  if (!/^[\w-]{43}$/.test(state) || state !== getCookie(request, cfg, 'oauth') || !code || code.length > 500) fail(400, 'Запрос входа истёк или отменён');
  const record = await store.run(async tx => {
    const id = digest(state);
    const saved = await tx.get<State>('sessions', id);
    if (!saved || saved.scope !== 'oauth' || saved.expires <= Date.now()) return fail(400, 'Запрос входа истёк');
    await tx.remove('sessions', id);
    return saved;
  });
  const result = await external('https://discord.com/api/v10/oauth2/token', {
    method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: `${cfg.origin}/api/auth/callback`, code }),
    signal: AbortSignal.timeout(7000),
  });
  if (!result.ok) throw new HttpError(502, 'Discord не подтвердил вход');
  const credential = z.object({ access_token: z.string().min(1) }).parse(await result.json());
  const profile = await external('https://discord.com/api/v10/users/@me', { headers: { authorization: `Bearer ${credential.access_token}` }, signal: AbortSignal.timeout(7000) });
  if (!profile.ok) fail(502, 'Профиль Discord недоступен');
  const discord = discordUser.parse(await profile.json());
  const value = token();
  const age = 7 * 86400;
  await store.run(async tx => {
    const old = await tx.get<User>('users', discord.id);
    await tx.put<User>('users', { id: discord.id, scope: '', name: discord.username, avatar: discord.avatar ? `https://cdn.discordapp.com/avatars/${discord.id}/${discord.avatar}.webp?size=128` : '', createdAt: old?.createdAt ?? Date.now() });
    const oldSession = getCookie(request, cfg, 'session');
    if (oldSession) await tx.remove('sessions', digest(oldSession));
    await tx.put<Session>('sessions', { id: digest(value), scope: 'session', userId: discord.id, csrf: token(), expires: Date.now() + age * 1000 });
  });
  return new Response(null, { status: 303, headers: [['Location', record.returnTo], ['Set-Cookie', cookie(cfg, 'session', value, age)], ['Set-Cookie', cookie(cfg, 'oauth', '', 0)], ['Cache-Control', 'no-store']] });
}
