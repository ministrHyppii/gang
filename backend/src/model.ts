import { z } from 'zod';
import type { Row } from '../../database/schema.ts';

export const key = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);
const title = z.string().trim().min(1).max(120);
const text = z.string().max(8000);
const time = z.iso.datetime({ offset: true }).nullable();
const order = z.number().int().min(0).max(9999);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const https = z.url({ protocol: /^https$/ }).max(1600);
export const link = z.union([z.string().regex(/^\/(?!\/)[a-zA-Z0-9/_-]*(#[a-zA-Z0-9_-]+)?$/), https, z.literal('')]);
const media = z.union([https, z.string().regex(/^\/(?:api\/media\/|assets\/)[a-zA-Z0-9_.-]+$/), z.literal('')]);
const status = z.enum(['visible', 'hidden', 'archived']);
export const category = z.object({ id: key, title, description: text, image: media, order, status });
export const nomination = category.extend({
  categoryId: key, rules: text, startsAt: time, endsAt: time,
  limit: z.number().int().min(1).max(20), canChange: z.boolean(), voting: z.enum(['scheduled', 'closed']),
});
export const nominee = z.object({ id: key, title, description: text, image: media, socials: z.array(z.object({ title, url: https })).max(12), video: z.union([https, z.literal('')]) });
export const member = z.object({ id: key, nominationId: key, nomineeId: key, image: media.optional(), order, status: z.enum(['visible', 'hidden', 'archived', 'disqualified']) });
export const announcement = z.object({
  id: key, title, body: text, image: media, placement: z.enum(['global', 'category', 'nomination', 'nominee', 'results']),
  targetId: key.or(z.literal('')), publishAt: time, color, kind: z.enum(['info', 'warning', 'banner']),
  pinned: z.boolean(), draft: z.boolean(),
});
export const block = z.object({
  id: key, type: z.enum(['heading', 'text', 'image', 'video', 'button', 'timer', 'banner', 'nominations', 'nominees', 'announcement', 'divider', 'results']),
  title: z.string().max(120), body: text, image: media, url: link, targetId: key.or(z.literal('')), hidden: z.boolean(),
});
export const page = z.object({ id: key, title, blocks: z.array(block).max(40) }).refine(
  value => new Set(value.blocks.map(item => item.id)).size === value.blocks.length,
  'Идентификаторы блоков должны быть уникальными',
);
export const theme = z.object({
  id: z.literal('main'), name: title, logo: media, favicon: media, banner: media, background: media,
  base: color, surface: color, foreground: color, accent: color,
  font: z.enum(['Unbounded', 'Manrope', 'system-ui']), heroTitle: title, heroSubtitle: text,
  heroLabel: z.string().max(120).default('ОДРП · Garry’s Mod'),
  siteDescription: z.string().max(300).default('Gang Award — голосование за лучшие банды ОДРП в Garry’s Mod.'),
  nomineesHeading: title.default('Кандидаты'),
  voteButton: title.default('Сохранить выбор'),
  categoriesLabel: z.string().max(120).default('Выбор сообщества'),
  categoriesTitle: title.default('Номинации'),
  categoryButton: z.string().max(120).default('Все номинации'),
  topics: z.string().max(240).default('БАНДЫ · ОДРП · GARRY’S MOD'),
  button: z.object({ title, url: link }), nav: z.array(z.object({ title, url: link })).max(12),
  footer: text, contact: z.string().max(300), socials: z.array(z.object({ title, url: https })).max(12),
  audioUrl: z.union([https, z.string().regex(/^\/api\/media\/[a-z0-9_-]+$/), z.literal('')]).default(''), audioTitle: z.string().max(120).default('Радио'), audioLoop: z.boolean().default(false),
  buttonSoundUrl: z.union([https, z.string().regex(/^\/api\/media\/[a-z0-9_-]+$/), z.literal('')]).default(''),
  buttonSound: z.enum(['switch', 'soft', 'pop']).default('switch'),
  featureEnabled: z.boolean().default(false), featureType: z.enum(['gif', 'video', 'stream']).default('gif'),
  featureTitle: z.string().max(120).default(''),
  featureUrl: z.union([https, z.string().regex(/^\/api\/media\/[a-z0-9_-]+$/), z.literal('')]).default(''),
  featurePoster: media.default(''), featureStartsAt: time.default(null), featureEndsAt: time.default(null),
  featureLoop: z.boolean().default(true),
}).superRefine((value, ctx) => {
  if (value.featureStartsAt && value.featureEndsAt && Date.parse(value.featureEndsAt) <= Date.parse(value.featureStartsAt)) {
    ctx.addIssue({ code: 'custom', path: ['featureEndsAt'], message: 'Окончание должно быть позже начала' });
  }
  if (value.featureType === 'stream' && value.featureUrl) {
    let host = '';
    try { host = new URL(value.featureUrl).hostname.toLowerCase(); } catch { /* Relative URLs cannot be embedded streams. */ }
    const hosts = ['youtube.com', 'www.youtube.com', 'www.youtube-nocookie.com', 'rutube.ru', 'www.rutube.ru', 'vk.com', 'vkvideo.ru', 'www.vkvideo.ru'];
    if (!hosts.includes(host)) ctx.addIssue({ code: 'custom', path: ['featureUrl'], message: 'Для эфира используйте ссылку встраивания YouTube, Rutube или VK' });
  }
});
export const period = z.object({
  id: z.literal('main'), startsAt: time, endsAt: time,
  status: z.enum(['scheduled', 'paused', 'ended']), publication: z.enum(['auto', 'manual']),
});
export const ballot = z.object({ memberIds: z.array(key).max(20).refine(items => new Set(items).size === items.length), revision: z.number().int().nonnegative() });
export const roles = ['user', 'moderator', 'admin1', 'admin2', 'admin', 'admin3', 'admin4', 'admin5', 'owner'] as const;
export type Role = typeof roles[number];
export type Category = z.infer<typeof category> & Row;
export type Nomination = z.infer<typeof nomination> & Row;
export type Nominee = z.infer<typeof nominee> & Row;
export type Member = z.infer<typeof member> & Row;
export type Announcement = z.infer<typeof announcement> & Row;
export type Block = z.infer<typeof block>;
export type Page = z.infer<typeof page>;
export type Theme = z.infer<typeof theme>;
export type Period = z.infer<typeof period> & Row;
export type User = Row & { name: string; avatar: string; createdAt: number };
export type Identity = { user: User; role: Role; csrf: string; sessionId: string };
export type Vote = Row & { userId: string; memberIds: string[]; revision: number; at: number };
export type VoteEvent = Row & { userId: string; from: string[]; to: string[]; at: number; revision: number };
export type Tally = Row & { count: number };
export type Audit = Row & { by: string; action: string; target: string; at: number; before?: unknown; after?: unknown };
export type Result = { nominationId: string; title: string; entries: { memberId: string; nominee: string; count: number; percent: number; place: number }[]; total: number };
export type Snapshot = Row & { finalizedAt: number; publishedAt: number | null; results: Result[] };
export type Suggestion = Row & { userId: string; title: string; kind: 'nomination' | 'participant' | 'other'; details: string; status: string; closed: boolean; createdAt: number; updatedAt: number };
export type SuggestionMessage = Row & { suggestionId: string; userId: string; role: Role; body: string; at: number };
