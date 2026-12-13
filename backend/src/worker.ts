import { DurableObject } from 'cloudflare:workers';
import { importMarker } from '../../database/schema.ts';
import { durable } from '../../database/durable.ts';
import { makeApi } from './api.ts';
import { config } from './auth.ts';
import type { ConfigVariables } from './auth.ts';
import { bootstrap } from './service.ts';
import { maintenance } from './maintenance.ts';

type Env = ConfigVariables & { MAINTENANCE_TOKEN?: string; AWARD_DB: DurableObjectNamespace<AwardDatabase>; ASSETS: Fetcher };
const paused = () => Response.json({ error: 'Сайт временно недоступен' }, {
  status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '3600' },
});
const maintenancePath = (path: string) => path.startsWith('/api/maintenance/');
export class AwardDatabase extends DurableObject<Env> {
  private store: ReturnType<typeof durable>;
  private initialized?: Promise<void>;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = durable(ctx.storage);
  }

  async fetch(request: Request) {
    if (maintenancePath(new URL(request.url).pathname)) {
      return maintenance(request, this.env, this.ctx.storage, this.store);
    }
    if (this.env.PUBLIC_DISABLED === 'true') return paused();
    try {
      const cfg = config(this.env);
      this.initialized ??= (async () => {
        if (await this.store.run(tx => tx.get('settings', importMarker))) throw new Error('Восстановление не завершено');
        await bootstrap(this.store);
      })().catch(error => {
        this.initialized = undefined;
        throw error;
      });
      await this.initialized;
      return await makeApi(this.store, cfg)(request, request.headers.get('CF-Connecting-IP') ?? 'unknown');
    } catch (error) {
      console.error('Ошибка инициализации API', error instanceof Error ? error.message : 'unknown');
      return paused();
    }
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> | Response {
    const path = new URL(request.url).pathname;
    if (env.PUBLIC_DISABLED === 'true' && !maintenancePath(path)) return paused();
    if (path === '/api' || path.startsWith('/api/')) return env.AWARD_DB.getByName('site').fetch(request);
    return env.ASSETS.fetch(request);
  },
};
