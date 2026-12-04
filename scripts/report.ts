/**
 * Builds results/RESULTS.md from results/latency.csv and results/sniper-M*.csv (plan Section 9.5):
 *   - latency table per kind: p50 / p95 / max of window_wall_ms, window_chain_s, leg1, leg2, exposed_blocks
 *   - histogram of window_wall_ms in 250 ms buckets (mermaid xychart-beta)
 *   - ablation table per mode: sniper included %, mean sniper P&L, mean Alice P&L
 *   - sample tx triplets (one SUSPEND, one RESOLVE) with explorer links
 *
 * Usage: npx tsx scripts/report.ts
 */
import { txUrl, type ChainKey } from './lib/chains.js';
import { env, writeText } from './lib/config.js';
import { readCsv } from './lib/csv.js';
import { loadDeployments } from './lib/deployments.js';
import { percentile } from './lib/market.js';

type R = Record<string, string>;
const num = (rows: R[], k: string) => rows.filter((r) => r[k] !== '').map((r) => Number(r[k])).filter(Number.isFinite);
const fmt = (x: number, digits = 2) => (Number.isFinite(x) ? (Number.isInteger(x) ? String(x) : x.toFixed(digits)) : '–');
const link = (key: ChainKey, h: string) => (h ? `[${h.slice(0, 10)}…](${txUrl(key, h as `0x${string}`)})` : '–');

function latencySection(lat: R[]): string {
  const metrics: [string, string, number][] = [
    ['window_wall_ms', 'Stale window, wall-clock (ms)', 0],
    ['window_chain_s', 'Stale window, chain time (s)', 2],
    ['leg1', 'leg1 Base → Lasna (s)', 2],
    ['leg2', 'leg2 Lasna → Unichain (s)', 2],
    ['exposed_blocks', 'Exposed Unichain blocks', 2],
  ];
  const out: string[] = ['## Latency: Base oracle report → Unichain mirror closed', ''];
  for (const kind of ['SUSPEND', 'RESOLVE']) {
    const all = lat.filter((r) => r.kind === kind);
    const ok = all.filter((r) => r.window_wall_ms !== '');
    out.push(`### ${kind} (n = ${ok.length}${all.length !== ok.length ? `, ${all.length - ok.length} without callback` : ''})`, '');
    out.push('| Metric | p50 | p95 | max |', '|---|---|---|---|');
    for (const [k, label, dg] of metrics) {
      const v = num(ok, k);
      out.push(`| ${label} | ${fmt(percentile(v, 50), dg)} | ${fmt(percentile(v, 95), dg)} | ${fmt(v.length ? Math.max(...v) : NaN, dg)} |`);
    }
    out.push('');
  }
  out.push(
    '- `window_wall_ms`: from the moment our poller first saw `Reported` on Base to the moment it saw the remote `Suspended`/`Resolved` on Unichain (± poll interval).',
    '- `window_chain_s`: Unichain close block timestamp − Base report block timestamp (1 s resolution).',
    '- `leg1` can be −1: Lasna and Base block timestamps are independent clocks with 1 s resolution; Reactive reacts in the same second.',
    '- `exposed_blocks`: Unichain blocks produced after the report and before the close, i.e. blocks where a stale bet could land.',
    '',
  );
  return out.join('\n');
}

function histogram(lat: R[]): string {
  const v = num(lat.filter((r) => r.window_wall_ms !== ''), 'window_wall_ms');
  if (!v.length) return '';
  const B = 250;
  const lo = Math.floor(Math.min(...v) / B) * B;
  const hi = Math.floor(Math.max(...v) / B) * B;
  const labels: string[] = [];
  const counts: number[] = [];
  for (let b = lo; b <= hi; b += B) {
    labels.push(`"${(b / 1000).toFixed(2)}"`);
    counts.push(v.filter((x) => x >= b && x < b + B).length);
  }
  return [
    `### Distribution of the wall-clock stale window (all ${v.length} loops, 250 ms buckets)`,
    '',
    '```mermaid',
    'xychart-beta',
    '  title "Stale window (s, bucket start) vs loops"',
    `  x-axis [${labels.join(', ')}]`,
    `  y-axis "loops" 0 --> ${Math.max(...counts) + 1}`,
    `  bar [${counts.join(', ')}]`,
    '```',
    '',
  ].join('\n');
}

function ablationSection(): string {
  const modes: [string, string][] = [
    ['M0', 'Baseline: no Reactive, keeper closes after ' + env.KEEPER_DELAY_S + ' s, no void'],
    ['M1', 'Speed only: Reactive callback, no void'],
    ['M2', 'LastCall: Reactive callback + void'],
  ];
  const out: string[] = [
    '## Sniper ablation',
    '',
    'Each round: Alice YES 3,000 and Bob NO 2,000 on the Unichain mirror. The oracle resolves YES on Base. A sniper polling Base every 100 ms fires a pre-signed YES 5,000 bet on the mirror the moment it sees the result.',
    '',
    '| Mode | Setup | Rounds | Sniper bet included | Sniper bet voided | Mean sniper P&L | Mean Alice P&L | p50 window (ms) |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const [m, label] of modes) {
    const rows = readCsv(`results/sniper-${m}.csv`);
    if (!rows.length) {
      out.push(`| ${m} | ${label} | 0 | – | – | – | – | – |`);
      continue;
    }
    const n = rows.length;
    const incl = rows.filter((r) => r.sniper_included === 'true').length;
    const voided = rows.filter((r) => r.sniper_voided === 'true').length;
    const mean = (k: string) => num(rows, k).reduce((a, b) => a + b, 0) / n;
    out.push(
      `| **${m}** | ${label} | ${n} | ${((100 * incl) / n).toFixed(0)}% (${incl}/${n}) | ${voided}/${incl} | ${fmt(mean('sniper_pnl'), 1)} | ${fmt(mean('alice_pnl'), 1)} | ${fmt(percentile(num(rows, 'window_wall_ms'), 50), 0)} |`,
    );
  }
  out.push(
    '',
    'P&L in mUSDC per round, gas excluded. The fair result for Alice is +2,000. Every late 5,000 bet that stands takes +1,250 from her (she gets +750); a voided late bet is refunded in full (sniper P&L 0) and Alice keeps +2,000.',
    '',
  );
  return out.join('\n');
}

function samples(lat: R[]): string {
  const out = ['## Sample full-loop tx triplets', '', '| Loop | Base `Reported` | Lasna `Relayed` | Unichain mirror | wall | chain |', '|---|---|---|---|---|---|'];
  for (const kind of ['SUSPEND', 'RESOLVE']) {
    const ok = lat.filter((r) => r.kind === kind && r.h0 && r.h1 && r.h2);
    if (!ok.length) continue;
    const med = percentile(num(ok, 'window_wall_ms'), 50);
    const r = ok.reduce((a, b) => (Math.abs(Number(b.window_wall_ms) - med) < Math.abs(Number(a.window_wall_ms) - med) ? b : a));
    out.push(`| ${kind} (round ${r.round}, median) | ${link('base', r.h0)} | ${link('lasna', r.h1)} | ${link('uni', r.h2)} | ${r.window_wall_ms} ms | ${r.window_chain_s} s |`);
  }
  out.push('');
  return out.join('\n');
}

function main() {
  const d = loadDeployments();
  const lat = readCsv('results/latency.csv');
  const md = [
    '# LastCall results',
    '',
    `Generated ${new Date().toISOString()} from \`results/latency.csv\` and \`results/sniper-M*.csv\`. Home chain Base Sepolia, mirror Unichain Sepolia, Reactive Lasna. Deployment commit \`${d.commit ?? '?'}\`, delta ${env.DELTA_S} s, poll ${env.POLL_MS} ms.`,
    '',
    latencySection(lat),
    histogram(lat),
    ablationSection(),
    samples(lat),
  ].join('\n');
  writeText('results/RESULTS.md', md);
  console.log(md);
}

main();
