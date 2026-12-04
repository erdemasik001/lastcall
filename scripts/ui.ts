/**
 * LastCall live monitor (plan Stretch S2). Bundles ui/src/main.ts with esbuild and serves ui/ on localhost.
 *
 *   /rpc/{base,uni,lasna}  JSON-RPC proxy to the RPC URLs in .env, so API keys never reach the browser
 *   /config.json           deployments, role labels, RPC paths and a recorded round to show when idle
 *   /results.json          latency + ablation summary computed from results/*.csv
 *
 * `npm run ui:build` produces the same page as a static site that talks to public RPCs directly.
 *
 * Usage: npm run ui  →  http://localhost:5173   (open it, then run `npm run round` or `npm run sniper` in another terminal)
 */
import { build } from 'esbuild';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { CHAINS } from './lib/chains.js';
import { ROOT } from './lib/config.js';
import { uiConfig, uiResults } from './lib/ui-data.js';

const PORT = Number(process.env.UI_PORT ?? 5173);
const UI = resolve(ROOT, 'ui');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};
// Base reads go to the public endpoint by default so the monitor doesn't eat the Alchemy rate limit the sniper and
// harness need (Base logs at 5 blocks/s are the heaviest stream). Override with UI_BASE_RPC.
const RPC: Record<string, string> = {
  base: process.env.UI_BASE_RPC || 'https://sepolia.base.org',
  uni: CHAINS.uni.rpc,
  lasna: CHAINS.lasna.rpc,
};

function body(req: IncomingMessage): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const parts: Buffer[] = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => ok(Buffer.concat(parts)));
    req.on('error', fail);
  });
}

async function main() {
  const cfg = JSON.stringify(await uiConfig({ base: 'rpc/base', uni: 'rpc/uni', lasna: 'rpc/lasna' }));
  await build({
    entryPoints: [join(UI, 'src/main.ts')],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    outfile: join(UI, 'dist/app.js'),
    logLevel: 'warning',
  });

  createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const rpc = url.pathname.match(/^\/rpc\/(base|uni|lasna)$/);
      if (rpc && req.method === 'POST') {
        const r = await fetch(RPC[rpc[1]], { method: 'POST', headers: { 'content-type': 'application/json' }, body: new Uint8Array(await body(req)) });
        res.writeHead(r.status, { 'content-type': 'application/json' });
        res.end(Buffer.from(await r.arrayBuffer()));
        return;
      }
      if (url.pathname === '/config.json' || url.pathname === '/results.json') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(url.pathname === '/config.json' ? cfg : JSON.stringify(uiResults()));
        return;
      }
      const rel = url.pathname === '/' ? 'index.html' : normalize(url.pathname).replace(/^[/\\]+/, '');
      const file = resolve(UI, rel);
      if (!file.startsWith(UI) || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      createReadStream(file).pipe(res);
    } catch (e) {
      res.writeHead(502, { 'content-type': 'text/plain' }).end((e as Error).message);
    }
  }).listen(PORT, '127.0.0.1', () => console.log(`LastCall monitor → http://localhost:${PORT}`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
