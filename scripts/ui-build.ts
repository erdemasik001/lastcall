/**
 * Builds the live monitor as a static site in ui-site/, deployed with `cd ui-site && vercel deploy --prod`. The page reads the chains
 * through public RPC endpoints, so no key is involved:
 *
 *   npm run ui:build   →  ui-site/{index.html, style.css, dist/app.js, config.json, results.json}
 *
 * Override the endpoints with UI_PUBLIC_{BASE,UNI,LASNA}_RPC if needed.
 */
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT } from './lib/config.js';
import { uiConfig, uiResults } from './lib/ui-data.js';

const UI = resolve(ROOT, 'ui');
const OUT = resolve(ROOT, 'ui-site');
const RPC = {
  base: process.env.UI_PUBLIC_BASE_RPC || 'https://sepolia.base.org',
  uni: process.env.UI_PUBLIC_UNI_RPC || 'https://sepolia.unichain.org',
  lasna: process.env.UI_PUBLIC_LASNA_RPC || 'https://lasna-rpc.rnk.dev/',
};
const LIMITS = {
  /** eth_getLogs block limits of the public endpoints (Base answers 413 at 500 blocks, Unichain 400 at 5000). */
  chunk: { base: 100, uni: 1000, lasna: 500 },
  /**
   * The public Unichain RPC allows a burst of ~16 eth_getLogs, refilled at ~1/s. A log query per 1 s block would
   * keep that budget empty, so poll it every 1.5 s and leave room for the replay on page load.
   */
  pollMs: { base: 300, uni: 1500, lasna: 500 },
};

async function main() {
  // Keep the Vercel project link (.vercel/, .env.local) so redeploys need no `vercel link`, which would also
  // connect the Git repo and make every push deploy the repo root instead of this site.
  mkdirSync(OUT, { recursive: true });
  for (const f of readdirSync(OUT)) if (f !== '.vercel' && f !== '.env.local') rmSync(join(OUT, f), { recursive: true, force: true });
  mkdirSync(join(OUT, 'dist'), { recursive: true });
  await build({
    entryPoints: [join(UI, 'src/main.ts')],
    bundle: true,
    format: 'esm',
    target: 'es2022',
    minify: true,
    outfile: join(OUT, 'dist/app.js'),
    logLevel: 'warning',
  });
  copyFileSync(join(UI, 'index.html'), join(OUT, 'index.html'));
  copyFileSync(join(UI, 'style.css'), join(OUT, 'style.css'));
  const cfg = await uiConfig(RPC, LIMITS);
  writeFileSync(join(OUT, 'config.json'), JSON.stringify(cfg, null, 1));
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(uiResults(), null, 1));
  writeFileSync(join(OUT, '.nojekyll'), '');
  console.log(`built ${OUT}`);
  console.log(`featured round: ${cfg.featured ? `${cfg.featured.id} (${cfg.featured.mode}, ${cfg.featured.windowMs} ms)` : 'none'}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
