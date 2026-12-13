import type { Config } from './auth.ts';
import type { Announcement, Identity, Page, Period, Result, Theme } from './model.ts';
import type { publicCatalog } from './public.ts';
import type { stats } from './service.ts';
export type AdminStats = Awaited<ReturnType<typeof stats>>;
export type PublicSite = Awaited<ReturnType<typeof publicCatalog>> & {
  theme: Theme; pages: Page[]; announcements: Announcement[]; period: Period; serverNow: number;
  status: 'pending' | 'open' | 'paused' | 'ended'; resultsPublished: boolean;
};
export type Me = { profile: Omit<Identity, 'sessionId'> | null; captchaSiteKey: Config['captchaSiteKey']; loginAvailable: boolean };
export type PublicResults = { published: false; status: PublicSite['status'] } |
  { published: true; results: Result[]; announcements: Announcement[]; publishedAt: number; finalizedAt: number };
