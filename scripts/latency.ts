/**
 * Latency experiment (plan Section 9.3). Each round, home = Base, mirror = Unichain:
 *   1. createMarket on both chains (delta = DELTA_S, voidEnabled = true)
 *   2. Alice YES 3,000 and Bob NO 2,000 on the mirror
 *   3. oracle.suspend on Base → measure the loop
 *   4. wait 2 s
 *   5. oracle.resolve(YES) on Base → measure the loop
 *   6. settle the mirror, Alice and Bob claim
 *
 * A failed round is logged and skipped; the CSV is rewritten after every round, so partial runs keep their data.
 *
 * Usage: npx tsx scripts/latency.ts [--rounds 50] [--append]
 * Output: results/latency.csv + p50/p95/max summary on the console
 */
import { keccak256, toHex, type Hex } from 'viem';
import { env, sleep } from './lib/config.js';
import { loadAbi } from './lib/contracts.js';
import { readCsv, writeCsv, type Row } from './lib/csv.js';
import { KIND_NAME, KIND_RESOLVE, KIND_SUSPEND, OUTCOME_YES, loadDeployments, side, type Deployments } from './lib/deployments.js';
import { c, log } from './lib/log.js';
import { measureLoop, type LoopResult } from './lib/loop.js';
import { claimMirror, createBoth, honestBets, percentile, settleMirror } from './lib/market.js';
import { sendWrite, waitReceipt } from './lib/tx.js';

const argv = process.argv.slice(2);
const opt = (n: string, d: number) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? Number(argv[i + 1]) : d;
};
const ROUNDS = opt('rounds', env.ROUNDS);
const APPEND = argv.includes('--append');
const OUT = 'results/latency.csv';

export const LATENCY_COLUMNS = [
  'round', 'kind', 'b0', 'ts0', 'ts0_ms', 'w0', 'h0', 'b1', 'ts1', 'w1', 'h1', 'b2', 'ts2', 'w2', 'h2',
  'window_chain_s', 'window_wall_ms', 'leg1', 'leg2', 'exposed_blocks', 'market_id',
] as const;

function toRow(round: number, r: LoopResult): Row {
  return {
    round,
    kind: KIND_NAME[r.kind],
    b0: r.origin.block,
    ts0: r.origin.ts,
    ts0_ms: r.origin.tsMs,
    w0: r.origin.wallMs,
    h0: r.origin.txHash,
    b1: r.lasna?.block,
    ts1: r.lasna?.ts,
    w1: r.lasna?.wallMs,
    h1: r.lasna?.txHash,
    b2: r.dest?.block,
    ts2: r.dest?.ts,
    w2: r.dest?.wallMs,
    h2: r.dest?.txHash,
    window_chain_s: r.windowChainS,
    window_wall_ms: r.windowWallMs,
    leg1: r.leg1,
    leg2: r.leg2,
    exposed_blocks: r.exposedBlocks,
    market_id: r.marketId,
  };
}

const report = (d: Deployments, id: Hex, fn: 'suspend' | 'resolve') => async () => {
  const hash = await sendWrite('base', 'deployer', {
    address: side(d, 'base').oracle,
    abi: loadAbi('OutcomeOracle'),
    functionName: fn,
    args: fn === 'suspend' ? [id] : [id, OUTCOME_YES],
  });
  void waitReceipt('base', hash, fn).catch((e) => log.err(e.message));
  return hash;
};

async function oneRound(d: Deployments, round: number): Promise<LoopResult[]> {
  const id = keccak256(toHex(`lastcall-latency-${Date.now()}-${round}`)) as Hex;
  await createBoth(d, id, env.DELTA_S, true);
  await honestBets(d, id);

  const sus = await measureLoop({ d, marketId: id, kind: KIND_SUSPEND, originKey: 'base', destKey: 'uni', send: report(d, id, 'suspend') });
  await sleep(2_000);
  const res = await measureLoop({ d, marketId: id, kind: KIND_RESOLVE, originKey: 'base', destKey: 'uni', send: report(d, id, 'resolve') });

  if (res.dest) {
    await settleMirror(d, id);
    await Promise.all([claimMirror(d, id, 'alice'), claimMirror(d, id, 'bob')]);
  } else {
    log.warn(`round ${round}: mirror not resolved by callback, skipping settle/claim`);
  }
  return [sus, res];
}

function summarize(rows: Record<string, string>[]) {
  const metrics = ['window_wall_ms', 'window_chain_s', 'leg1', 'leg2', 'exposed_blocks'] as const;
  for (const kind of ['SUSPEND', 'RESOLVE']) {
    const ks = rows.filter((r) => r.kind === kind && r.window_wall_ms !== '');
    console.log(c.bold(`\n${kind}  (n = ${ks.length})`));
    for (const m of metrics) {
      const v = ks.map((r) => Number(r[m]));
      const f = (x: number) => (Number.isFinite(x) ? (m === 'window_wall_ms' ? x.toFixed(0) : x.toFixed(2)) : '-');
      console.log(`  ${m.padEnd(15)} p50 ${f(percentile(v, 50)).padStart(7)}   p95 ${f(percentile(v, 95)).padStart(7)}   max ${f(Math.max(...v)).padStart(7)}`);
    }
  }
}

async function main() {
  const d = loadDeployments();
  const rows: Row[] = APPEND ? (readCsv(OUT) as Row[]) : [];
  const start = rows.length ? Math.max(...rows.map((r) => Number(r.round))) + 1 : 1;
  console.log(c.bold(`LastCall latency · ${ROUNDS} rounds from #${start} · Base → Unichain · delta ${env.DELTA_S}s · poll ${env.POLL_MS}ms`));

  let failed = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const round = start + i;
    const t = Date.now();
    try {
      const loops = await oneRound(d, round);
      for (const l of loops) rows.push(toRow(round, l));
      writeCsv(OUT, LATENCY_COLUMNS, rows);
      const [s, r] = loops;
      const fmt = (l: LoopResult) => (l.dest ? `${l.windowWallMs}ms/${l.windowChainS}s` : c.red('no callback'));
      log.ok(`round ${String(round).padStart(3)}  SUSPEND ${fmt(s)}  RESOLVE ${fmt(r)}  ${c.dim(`(${((Date.now() - t) / 1000).toFixed(1)}s)`)}`);
    } catch (e) {
      failed++;
      log.err(`round ${round} failed: ${(e as Error).message.split('\n')[0]}`);
      await sleep(3_000);
    }
  }

  summarize(readCsv(OUT));
  console.log(c.dim(`\n${failed} failed round(s). wrote ${OUT}`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
