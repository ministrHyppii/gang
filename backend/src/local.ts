import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createServer as viteServer } from 'vite';
import { sqlite } from '../../database/sqlite.ts';
import { config } from './auth.ts';
import { makeApi } from './api.ts';
import { bootstrap } from './service.ts';

const cfg = config();
const store = sqlite(process.env.SQLITE_PATH || '.data/slay.sqlite');
await bootstrap(store);
const api = makeApi(store, cfg);
const port = Number(process.env.PORT ?? (new URL(cfg.origin).port || 3000));
const instance = createServer(async (req, res) => {
  if (!req.url?.startsWith('/api/')) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    vite.middlewares(req, res);
    return;
  }
  try {
    const target = new URL(cfg.origin);
    const index = req.url.indexOf('?');
    target.pathname = index === -1 ? req.url : req.url.slice(0, index);
    target.search = index === -1 ? '' : req.url.slice(index);
    const incoming = new Request(target, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      ...(!['GET', 'HEAD'].includes(req.method ?? '') ? { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } : {}),
    });
    const output = await api(incoming, req.socket.remoteAddress ?? 'unknown');
    res.statusCode = output.status;
    for (const [name, value] of output.headers) if (name !== 'set-cookie') res.setHeader(name, value);
    if (output.headers.has('set-cookie')) res.setHeader('Set-Cookie', output.headers.getSetCookie());
    res.end(Buffer.from(await output.arrayBuffer()));
  } catch {
    res.writeHead(500).end('Ошибка сервера');
  }
});
const vite = await viteServer({
  root: fileURLToPath(new URL('../../frontend', import.meta.url)),
  server: { middlewareMode: true, allowedHosts: [new URL(cfg.origin).hostname, '.preview.chatgpt.site'], hmr: { server: instance } },
  appType: 'spa',
});
instance.listen(port, '0.0.0.0', () => console.log(`Gang Award запущен на порту ${port}`));
