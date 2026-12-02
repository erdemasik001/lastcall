/**
 * Phase 0 — block timestamp probe.
 * For Base Sepolia, Unichain Sepolia and Lasna: prints 30 consecutive block timestamps + intervals, then samples
 * live block arrival (wall clock) for a few seconds.
 * Answers: is `block.timestamp` in seconds or ms? Do blocks share a timestamp? What is the real cadence?
 *
 * Usage: npx tsx scripts/probe-blocktime.ts [--blocks 30] [--live-s 6]
 * Output: console + results/probe-blocktime.md
 */
import { CHAINS, publicClient, type ChainKey } from './lib/chains.js';
import { sleep, writeText } from './lib/config.js';
import { c, pct } from './lib/log.js';

const argv = process.argv.slice(2);
const arg = (name: string, d: number) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? Number(argv[i + 1]) : d;
};
const N = arg('blocks', 30);
const LIVE_S = arg('live-s', 6);
const LIVE_POLL_MS = 50;

const STANDARD_KEYS = new Set([
  'baseFeePerGas', 'blobGasUsed', 'difficulty', 'excessBlobGas', 'extraData', 'gasLimit', 'gasUsed', 'hash',
  'logsBloom', 'miner', 'mixHash', 'nonce', 'number', 'parentBeaconBlockRoot', 'parentHash', 'receiptsRoot',
  'sha3Uncles', 'size', 'stateRoot', 'timestamp', 'totalDifficulty', 'transactions', 'transactionsRoot', 'uncles',
  'withdrawals', 'withdrawalsRoot', 'requestsHash', 'sealFields', 'author', 'signature', 'step',
]);

interface Summary {
  key: ChainKey;
  unit: string;
  minDt: number;
  medDt: number;
  maxDt: number;
  sharedTs: number;
  headLagS: number;
  liveBlocks: number;
  liveMedMs: number;
  liveMinMs: number;
  liveMaxMs: number;
  extraKeys: string[];
  msDt: string;
  table: string;
}

async function probeChain(key: ChainKey): Promise<Summary> {
  const client = publicClient(key);
  const latest = await client.getBlockNumber();
  const nums = Array.from({ length: N }, (_, i) => latest - BigInt(N - 1 - i));
  const raws = (await Promise.all(
    nums.map((n) => client.request({ method: 'eth_getBlockByNumber', params: [`0x${n.toString(16)}`, false] })),
  )) as unknown as Record<string, string>[];
  const nowS = Date.now() / 1000;
  const blocks = raws.map((r) => ({
    number: BigInt(r.number),
    timestamp: BigInt(r.timestamp),
    timestampMs: r.timestampMs ? BigInt(r.timestampMs) : undefined,
  }));
  const extraKeys = Object.keys(raws[raws.length - 1]).filter((k) => !STANDARD_KEYS.has(k));
  const hasMs = blocks.every((b) => b.timestampMs !== undefined);
  const dMs = hasMs ? blocks.slice(1).map((b, i) => Number(b.timestampMs! - blocks[i].timestampMs!)) : [];

  const ts = blocks.map((b) => Number(b.timestamp));
  const unit = ts[ts.length - 1] > 1e11 ? 'MILLISECONDS' : 'seconds';
  const dts = ts.slice(1).map((t, i) => t - ts[i]);
  const sharedTs = dts.filter((d) => d === 0).length;

  let table = hasMs
    ? `| block | timestamp | Δ (s) | timestampMs | Δ (ms) |\n|---|---|---|---|---|\n`
    : `| block | timestamp | Δ (s) |\n|---|---|---|\n`;
  blocks.forEach((b, i) => {
    table += `| ${b.number} | ${b.timestamp} | ${i === 0 ? '' : dts[i - 1]} |`;
    table += hasMs ? ` ${b.timestampMs} | ${i === 0 ? '' : dMs[i - 1]} |\n` : `\n`;
  });

  // Live arrival sampling: when does eth_blockNumber advance, in wall-clock ms?
  const arrivals: { n: bigint; t: number }[] = [];
  let last = await client.getBlockNumber();
  const end = Date.now() + LIVE_S * 1000;
  while (Date.now() < end) {
    try {
      const n = await client.getBlockNumber();
      if (n > last) {
        arrivals.push({ n, t: Date.now() });
        last = n;
      }
    } catch {
      /* rate limit: skip sample */
    }
    await sleep(LIVE_POLL_MS);
  }
  const gaps = arrivals.slice(1).map((a, i) => (a.t - arrivals[i].t) / Number(a.n - arrivals[i].n));

  return {
    key,
    unit,
    minDt: Math.min(...dts),
    medDt: pct(dts, 50),
    maxDt: Math.max(...dts),
    sharedTs,
    headLagS: nowS - ts[ts.length - 1],
    liveBlocks: arrivals.length,
    liveMedMs: pct(gaps, 50),
    liveMinMs: gaps.length ? Math.min(...gaps) : NaN,
    liveMaxMs: gaps.length ? Math.max(...gaps) : NaN,
    extraKeys,
    msDt: hasMs ? `${Math.min(...dMs)}/${pct(dMs, 50)}/${Math.max(...dMs)}` : '—',
    table,
  };
}

async function main() {
  console.log(c.bold(`Block timestamp probe — ${N} consecutive blocks + ${LIVE_S}s live sampling per chain\n`));
  const keys: ChainKey[] = ['base', 'uni', 'lasna'];
  const results = await Promise.all(keys.map(probeChain));

  let md = `# Block timestamp probe\n\nRun: ${new Date().toISOString()} · ${N} consecutive blocks per chain · live sampling ${LIVE_S}s @ ${LIVE_POLL_MS}ms\n\n`;
  md += `| Chain | ts unit | Δts min/med/max (s) | blocks sharing ts (of ${N - 1} gaps) | head lag vs local clock (s) | live: blocks seen | live: wall ms/block (min/med/max) | non-standard block fields | Δ timestampMs min/med/max |\n`;
  md += `|---|---|---|---|---|---|---|---|---|\n`;
  for (const r of results) {
    const line = `| ${CHAINS[r.key].label} | ${r.unit} | ${r.minDt}/${r.medDt}/${r.maxDt} | ${r.sharedTs} | ${r.headLagS.toFixed(2)} | ${r.liveBlocks} | ${r.liveMinMs.toFixed(0)}/${r.liveMedMs.toFixed(0)}/${r.liveMaxMs.toFixed(0)} | ${r.extraKeys.join(', ') || '—'} | ${r.msDt} |\n`;
    md += line;
    console.log(
      `${c.cyan(CHAINS[r.key].label.padEnd(6))} unit=${r.unit}  Δts min/med/max=${r.minDt}/${r.medDt}/${r.maxDt}s  shared-ts=${r.sharedTs}/${N - 1}  head-lag=${r.headLagS.toFixed(2)}s  live=${r.liveBlocks} blocks, ${r.liveMedMs.toFixed(0)}ms/block (min ${r.liveMinMs.toFixed(0)}, max ${r.liveMaxMs.toFixed(0)})  extra-fields=[${r.extraKeys.join(',')}]  Δms=${r.msDt}`,
    );
  }
  for (const r of results) md += `\n## ${CHAINS[r.key].label}\n\n${r.table}`;
  const p = writeText('results/probe-blocktime.md', md);
  console.log(`\n${c.green('wrote')} ${p}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
