/**
 * LastCall live monitor (plan Stretch S2). Bundles ui/src/main.ts with esbuild and serves ui/ on localhost.
 *
 *   /rpc/{base,uni,lasna}  JSON-RPC proxy to the RPC URLs in .env, so API keys never reach the browser
 *   /api/config            deployments + the public addresses of Alice / Bob / Sniper (labels only)
 *   /api/results           latency + ablation summary computed from results/*.csv
 *
 * Usage: npm run ui  →  http://localhost:5173   (open it, then run `npm run round` or `npm run sniper` in another terminal)
 */
import { build } from 'esbuild';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { CHAINS } from './lib/chains.js';
import { ROOT } from './lib/config.js';
import { readCsv } from './lib/csv.js';
import { loadDeployments } from './lib/deployments.js';
import { percentile } from './lib/market.js';
import { account, ROLES, type Role } from './lib/wallets.js';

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

function config() {
  const roles: Record<string, string> = {};
  for (const r of Object.keys(ROLES) as Role[]) if (r !== 'deployer') roles[account(r).address.toLowerCase()] = r;
  return { deployments: loadDeployments(), roles };
}

function results() {
  const lat = readCsv('results/latency.csv').filter((r) => r.window_wall_ms !== '');
  const num = (rows: Record<string, string>[], k: string) => rows.map((r) => Number(r[k])).filter(Number.isFinite);
  const stat = (rows: Record<string, string>[], k: string) => {
    const v = num(rows, k);
    return { p50: percentile(v, 50), p95: percentile(v, 95), max: v.length ? Math.max(...v) : NaN, n: v.length };
  };
  const latency = Object.fromEntries(
    ['SUSPEND', 'RESOLVE'].map((k) => {
      const rows = lat.filter((r) => r.kind === k);
      return [k, { wallMs: stat(rows, 'window_wall_ms'), chainS: stat(rows, 'window_chain_s'), exposed: stat(rows, 'exposed_blocks') }];
    }),
  );
  const all = num(lat, 'window_wall_ms');
  const B = 250;
  const lo = all.length ? Math.floor(Math.min(...all) / B) * B : 0;
  const hi = all.length ? Math.floor(Math.max(...all) / B) * B : 0;
  const histogram: { from: number; count: number }[] = [];
  for (let b = lo; b <= hi; b += B) histogram.push({ from: b, count: all.filter((x) => x >= b && x < b + B).length });
  const ablation = ['M0', 'M1', 'M2'].map((mode) => {
    const rows = readCsv(`results/sniper-${mode}.csv`);
    const n = rows.length || 1;
    const mean = (k: string) => num(rows, k).reduce((a, b) => a + b, 0) / n;
    return {
      mode,
      rounds: rows.length,
      included: rows.filter((r) => r.sniper_included === 'true').length,
      voided: rows.filter((r) => r.sniper_voided === 'true').length,
      sniperPnl: mean('sniper_pnl'),
      alicePnl: mean('alice_pnl'),
      windowP50: percentile(num(rows, 'window_wall_ms'), 50),
    };
  });
  return { loops: all.length, latency, histogram, ablation };
}

async function main() {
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
      if (url.pathname === '/api/config' || url.pathname === '/api/results') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(url.pathname === '/api/config' ? config() : results()));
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
