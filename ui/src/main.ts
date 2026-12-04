/**
 * LastCall live monitor. Polls the Base oracle, the Lasna RC and the Unichain mirror market through the local
 * /rpc proxy (scripts/ui.ts), follows the newest mirror market, and shows the stale window as it happens.
 */
import { createPublicClient, http, parseEventLogs, type Abi, type Hex, type Log, type PublicClient } from 'viem';
import marketArtifact from '../../out/LastCallMarket.sol/LastCallMarket.json';
import oracleArtifact from '../../out/OutcomeOracle.sol/OutcomeOracle.json';
import rcArtifact from '../../out/LastCallReactive.sol/LastCallReactive.json';

type ChainKey = 'base' | 'uni' | 'lasna';
const marketAbi = marketArtifact.abi as Abi;
const oracleAbi = oracleArtifact.abi as Abi;
const rcAbi = rcArtifact.abi as Abi;

const KIND_SUSPEND = 1;
const KIND_RESOLVE = 2;
const OUTCOME = ['NO', 'YES', 'INVALID'];
const U = 1_000_000;
const EXPLORER: Record<ChainKey, string> = {
  base: 'https://sepolia.basescan.org/tx/',
  uni: 'https://sepolia.uniscan.xyz/tx/',
  lasna: 'https://lasna.reactscan.net/tx/',
};
let POLL_MS: Record<ChainKey, number> = { base: 300, uni: 400, lasna: 500 };
/** Re-scan a few recent blocks every poll: a load-balanced RPC node may index a log a moment late. */
const OVERLAP: Record<ChainKey, bigint> = { base: 10n, uni: 3n, lasna: 4n };
const LOOKBACK: Record<ChainKey, bigint> = { base: 60n, uni: 30n, lasna: 120n };
/**
 * Blocks per eth_getLogs request. Alchemy's free tier caps Unichain at 10 (dev server); the static build serves
 * larger limits for the public endpoints in config.json, so a page load makes far fewer requests.
 */
let CHUNK: Record<ChainKey, bigint> = { base: 100n, uni: 10n, lasna: 500n };

// ---------- state ----------
interface Seen {
  tx: Hex;
  block: bigint;
  seen: number; // Date.now() when this page first saw the log
}
interface Report extends Seen { outcome: number; at: number; /** Base block timestamp in ms (Base RPCs expose timestampMs). */ tsMs?: number }
interface Close extends Seen { kind: number; remote: boolean; keeper: boolean; outcome?: number; blockTs?: number }
interface Bet extends Seen { index: number; bettor: string; side: number; amount: number; ts: number }
interface Claim extends Seen { payout: number; refund: number }
interface Market {
  id: Hex;
  createdBlock: bigint;
  delta: number;
  voidEnabled: boolean;
  reports: Map<number, Report>;
  relayed: Map<number, Seen & { blockTs?: number }>;
  closes: Map<number, Close>;
  bets: Bet[];
  voided: Set<number>;
  settled?: Seen & { voidedCount: number; voidedAmount: number };
  claims: Map<string, Claim>;
}

const markets = new Map<Hex, Market>();
const seenLogs = new Set<string>();
const heads: Partial<Record<ChainKey, bigint>> = {};
const pinned = new URLSearchParams(location.search).get('id') as Hex | null;
let current: Hex | null = pinned;
let roles: Record<string, string> = {};
let results: Results | null = null;
interface Featured { id: Hex; mode: string; windowMs: number; ranges: Record<ChainKey, [string, string]> }
/** A recorded LastCall round, replayed from chain logs so the page isn't empty when nothing is running. */
let featured: Featured | null = null;
let replaying = false;

function market(id: Hex): Market {
  let m = markets.get(id);
  if (!m) {
    m = { id, createdBlock: 0n, delta: 0, voidEnabled: false, reports: new Map(), relayed: new Map(), closes: new Map(), bets: [], voided: new Set(), claims: new Map() };
    markets.set(id, m);
  }
  return m;
}

// ---------- chain access ----------
// RPC URLs come from config.json: the dev server's /rpc proxy, or public endpoints on the static site.
// cacheTime 0: viem otherwise caches getBlockNumber for 4 s, which would hold toBlock (and every event) seconds behind.
const client = (url: string) => createPublicClient({ cacheTime: 0, transport: http(new URL(url, location.href).href, { retryCount: 1 }) }) as PublicClient;
let clients: Record<ChainKey, PublicClient>;

interface Source {
  key: ChainKey;
  addresses: Hex[];
  abi: Abi;
  from: bigint | null;
}


async function poll(src: Source) {
  const c = clients[src.key];
  const latest = await c.getBlockNumber();
  heads[src.key] = latest;
  if (src.from !== null && latest < src.from) return; // no new block since the last poll
  if (src.from === null) src.from = latest > LOOKBACK[src.key] ? latest - LOOKBACK[src.key] : 0n;
  const from = src.from > OVERLAP[src.key] ? src.from - OVERLAP[src.key] : 0n;
  const logs: Log[] = [];
  for (let f = from; f <= latest; f += CHUNK[src.key]) {
    const t = f + CHUNK[src.key] - 1n < latest ? f + CHUNK[src.key] - 1n : latest;
    logs.push(...((await c.getLogs({ address: src.addresses, fromBlock: f, toBlock: t })) as Log[]));
  }
  const fresh = logs.filter((l) => {
    const k = `${src.key}:${l.transactionHash}:${l.logIndex}`;
    if (seenLogs.has(k)) return false;
    seenLogs.add(k);
    return true;
  });
  const decoded = parseEventLogs({ abi: src.abi, logs: fresh, strict: false }) as unknown as DecodedLog[];
  for (const l of decoded) handle(src.key, l);
  src.from = latest + 1n;
}

/** Block time in ms: Base RPCs expose timestampMs, the other chains have 1 s timestamps. */
/** Public RPCs answer 429 when a page load bursts; the replay retries with backoff instead of giving up. */
async function retry<T>(fn: () => Promise<T>, tries = 8): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries - 1) throw e;
      await new Promise((r) => setTimeout(r, Math.min(4000, 400 * 2 ** i)));
    }
  }
}

async function blockMs(key: ChainKey, n: bigint): Promise<number> {
  const b = (await clients[key].request({ method: 'eth_getBlockByNumber', params: [`0x${n.toString(16)}`, false] } as never)) as {
    timestamp: string;
    timestampMs?: string;
  };
  return b.timestampMs ? Number(BigInt(b.timestampMs)) : Number(BigInt(b.timestamp)) * 1000;
}

/** Loads the recorded round's logs once, stamping each with its block time instead of "now". */
async function replay(src: Source, f: Featured) {
  const [lo, hi] = f.ranges[src.key].map(BigInt);
  const logs: Log[] = [];
  for (let b = lo; b <= hi; b += CHUNK[src.key]) {
    const t = b + CHUNK[src.key] - 1n < hi ? b + CHUNK[src.key] - 1n : hi;
    logs.push(...((await retry(() => clients[src.key].getLogs({ address: src.addresses, fromBlock: b, toBlock: t }))) as Log[]));
  }
  for (const l of logs) seenLogs.add(`${src.key}:${l.transactionHash}:${l.logIndex}`);
  const decoded = parseEventLogs({ abi: src.abi, logs, strict: false }) as unknown as DecodedLog[];
  const times = new Map<bigint, number>();
  for (const n of new Set(decoded.map((l) => l.blockNumber))) times.set(n, await retry(() => blockMs(src.key, n)));
  for (const l of decoded) handle(src.key, l, times.get(l.blockNumber));
}

interface DecodedLog {
  eventName: string;
  args: Record<string, unknown>;
  transactionHash: Hex;
  blockNumber: bigint;
  address: Hex;
}

/** `at` is the log's block time in ms for replayed logs; live logs use the moment this page saw them. */
function handle(key: ChainKey, l: DecodedLog, at?: number) {
  const a = l.args;
  const base: Seen = { tx: l.transactionHash, block: l.blockNumber, seen: at ?? Date.now() };
  const n = (x: unknown) => Number(x);
  if (key === 'base' && l.eventName === 'Reported') {
    const m = market(a.marketId as Hex);
    if (m.reports.has(n(a.kind))) return;
    const rep: Report = { ...base, outcome: n(a.outcome), at: n(a.at), tsMs: at };
    m.reports.set(n(a.kind), rep);
    if (at !== undefined) return;
    // The whistle time is the Base block's own ms timestamp, not when this page happened to see the log.
    clients.base
      .request({ method: 'eth_getBlockByNumber', params: [`0x${l.blockNumber.toString(16)}`, false] } as never)
      .then((b) => {
        const blk = b as { timestamp: string; timestampMs?: string };
        rep.tsMs = blk.timestampMs ? Number(BigInt(blk.timestampMs)) : Number(BigInt(blk.timestamp)) * 1000;
      }, () => {});
  } else if (key === 'lasna' && l.eventName === 'Relayed') {
    if (n(a.targetChainId) !== 1301) return;
    const m = market(a.marketId as Hex);
    if (m.relayed.has(n(a.kind))) return;
    const rel: Seen & { blockTs?: number } = { ...base, blockTs: at === undefined ? undefined : Math.floor(at / 1000) };
    m.relayed.set(n(a.kind), rel);
    if (at !== undefined) return;
    clients.lasna.getBlock({ blockNumber: l.blockNumber }).then((b) => (rel.blockTs = Number(b.timestamp)), () => {});
  } else if (key === 'uni') {
    const m = market(a.id as Hex);
    switch (l.eventName) {
      case 'MarketCreated':
        if (n(a.homeChainId) !== 84532) return;
        m.createdBlock = l.blockNumber;
        m.delta = n(a.delta);
        m.voidEnabled = Boolean(a.voidEnabled);
        if (!pinned && (!current || markets.get(current)!.createdBlock <= l.blockNumber)) current = m.id;
        break;
      case 'BetPlaced':
        m.bets.push({ ...base, index: n(a.index), bettor: String(a.bettor).toLowerCase(), side: n(a.side), amount: n(a.amount) / U, ts: n(a.ts) });
        m.bets.sort((x, y) => x.index - y.index);
        break;
      case 'Suspended':
      case 'Resolved': {
        const kind = l.eventName === 'Suspended' ? KIND_SUSPEND : KIND_RESOLVE;
        if (m.closes.has(kind)) return;
        const remote = Boolean(a.remote);
        const close: Close = { ...base, kind, remote, keeper: !remote, outcome: a.outcome === undefined ? undefined : n(a.outcome) };
        m.closes.set(kind, close);
        if (at !== undefined) {
          close.blockTs = Math.floor(at / 1000);
          break;
        }
        clients.uni.getBlock({ blockNumber: l.blockNumber }).then((b) => (close.blockTs = Number(b.timestamp)), () => {});
        break;
      }
      case 'BetVoided':
        m.voided.add(n(a.index));
        break;
      case 'Settled':
        m.settled = { ...base, voidedCount: n(a.voidedCount), voidedAmount: n(a.voidedAmount) / U };
        break;
      case 'Claimed':
        m.claims.set(String(a.user).toLowerCase(), { ...base, payout: n(a.payout) / U, refund: n(a.refund) / U });
        break;
    }
  }
}

// ---------- derived view ----------
const firstBy = <T extends Seen>(xs: Iterable<T>) => [...xs].sort((x, y) => x.seen - y.seen)[0];

function view(m: Market) {
  const whistle = firstBy(m.reports.values()); // first home-chain report (suspend or final result)
  const close = firstBy(m.closes.values()); // first time the mirror stopped taking bets
  const cutoff = whistle ? Math.min(...[...m.reports.values()].map((r) => r.at)) : undefined;
  const result = m.reports.get(KIND_RESOLVE);
  let mode = 'LastCall: Reactive + void';
  if (!m.voidEnabled) mode = close && close.keeper ? 'No protection: keeper closes the mirror' : 'Reactive only: no void';
  if (!m.voidEnabled && !close && whistle && Date.now() - whistleMs(whistle) > 6000) mode = 'No protection: keeper closes the mirror';
  return { whistle, close, cutoff, result, mode };
}

// ---------- rendering ----------
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-4)}`;
const txLink = (k: ChainKey, h: Hex) => `<a href="${EXPLORER[k]}${h}" target="_blank" rel="noreferrer">${short(h)} ↗</a>`;
/** When the result became public: the Base block's ms timestamp if known, else when we saw the log. */
const whistleMs = (w: Report) => w.tsMs ?? w.seen;
const rel = (s: Seen, w?: Report) => (w ? `+${(Math.max(0, s.seen - whistleMs(w)) / 1000).toFixed(3)}s` : '');
const fmt = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 0 });
const ICON = {
  clock: '<svg viewBox="0 0 24 24"><path d="M12 7v5l3.2 2"/><circle cx="12" cy="12" r="8.5"/></svg>',
  arrow: '<svg viewBox="0 0 24 24"><path d="M4 12h16m-6-6l6 6-6 6"/></svg>',
};

function avatar(addr: string) {
  const hex = addr.replace(/^0x/, '');
  const hue = (o: number) => Math.round((parseInt(hex.slice(o, o + 4), 16) / 0xffff) * 360);
  return `<span class="avatar" style="background:linear-gradient(135deg,hsl(${hue(0)} 78% 60%),hsl(${hue(4)} 72% 40%))"></span>`;
}

function topbar() {
  const chip = (label: string, k: ChainKey, cls = '') =>
    `<span class="head-chip"><span class="dot ${heads[k] === undefined ? 'off' : cls}"></span>${label} <b class="mono" id="head-${k}">…</b></span>`;
  return `<header class="topbar"><div class="container topbar-inner">
    <div class="brand"><span class="brand-mark">${ICON.clock}</span>LastCall</div>
    <span class="faint" style="font-size:14px">live monitor</span>
    <div class="heads">${chip('Base Sepolia', 'base')}${chip('Reactive Lasna', 'lasna', 'react')}${chip('Unichain Sepolia', 'uni')}</div>
  </div></header>`;
}

function hero(m: Market | undefined) {
  const v = m && view(m);
  const tags = m
    ? `<span class="tag">market <b class="mono">${short(m.id)}</b></span>
       <span class="tag">home <b>Base</b> → mirror <b>Unichain</b></span>
       <span class="tag">delta <b>${m.delta}s</b></span>
       <span class="tag ${m.voidEnabled ? 'good' : 'bad'}">void ${m.voidEnabled ? 'ON' : 'OFF'}</span>
       <span class="tag ${m.voidEnabled ? 'good' : v!.mode.startsWith('No') ? 'bad' : 'warn'}">${esc(v!.mode)}</span>
       ${isReplay(m) ? `<span class="tag">recorded round · ${new Date(whistleMs(v!.whistle!)).toISOString().slice(0, 16).replace('T', ' ')} UTC · run <b class="mono">npm run sniper</b> to see one live</span>` : ''}`
    : replaying
      ? `<span class="tag">loading the last recorded LastCall round from chain…</span>`
      : `<span class="tag">waiting for a market… run <b class="mono">npm run round</b></span>`;
  return `<section class="container hero">
    <div>
      <span class="eyebrow">Every second counts · Reactive Omni</span>
      <h1>The whistle blew on Base.<br/><em>Is Unichain still taking bets?</em></h1>
      <p class="hero-sub">LastCall closes the mirror market seconds after the home oracle reports, and voids any bet that slipped into the stale window.</p>
      <div class="market-line">${tags}</div>
    </div>
    <div class="clock idle" id="clock">
      <div class="clock-label" id="clock-label">Stale window</div>
      <div class="clock-value" id="clock-value">0.000<small>s</small></div>
      <div class="clock-note" id="clock-note">Waiting for the oracle on Base.</div>
      <div class="clock-bar" id="clock-bar" style="width:0"></div>
    </div>
  </section>`;
}

/** Lasna's public RPC publishes heads in bursts, so show chain time: Lasna block ts − Base report ts (1 s resolution). */
function lasnaT(x: Seen & { blockTs?: number }, r?: Report) {
  if (x.blockTs === undefined || !r) return '…';
  const d = x.blockTs - r.at;
  return d <= 0 ? 'same sec' : `+${d}s`;
}

/** Rows animate in only the first time they are drawn, so re-renders never replay the entrance animation. */
const shown = new Set<string>();
const fresh = (key: string) => (shown.has(key) ? '' : (shown.add(key), ' fresh'));

function evRow(t: string, name: string, k: ChainKey, tx: Hex, cls = '') {
  return `<div class="ev ${cls}${fresh(`${k}:${tx}:${name}`)}"><span class="t">${t}</span><span class="name">${name}</span>${txLink(k, tx)}</div>`;
}

function flow(m: Market | undefined) {
  if (!m) return '';
  const v = view(m);
  const w = v.whistle;
  const kinds = [KIND_SUSPEND, KIND_RESOLVE];
  const label = (k: number, r?: { outcome: number }) => (k === KIND_SUSPEND ? 'SUSPEND' : `RESOLVE ${OUTCOME[r?.outcome ?? 1]}`);

  const homeState = v.result ? `<span class="state closed">Resolved ${OUTCOME[v.result.outcome]}</span>` : m.reports.size ? '<span class="state closed">Suspended</span>' : '<span class="state open">Open</span>';
  const baseEvents = kinds
    .filter((k) => m.reports.has(k))
    .map((k) => evRow(w ? `+${(Math.max(0, whistleMs(m.reports.get(k)!) - whistleMs(w)) / 1000).toFixed(3)}s` : '', `<b>Reported</b> ${label(k, m.reports.get(k))}<br/><span class="faint">oracle → home market closed in the same tx</span>`, 'base', m.reports.get(k)!.tx, 'good'))
    .join('');

  const lasnaEvents = kinds
    .filter((k) => m.relayed.has(k))
    .map((k) => evRow(lasnaT(m.relayed.get(k)!, m.reports.get(k)), `<b>react()</b> ${label(k, m.reports.get(k))}<br/><span class="faint">Relayed → callback to Unichain</span>`, 'lasna', m.relayed.get(k)!.tx, 'react'))
    .join('');
  const lasnaState = m.relayed.size ? '<span class="state react">Relayed</span>' : '<span class="state">Subscribed</span>';

  const c = v.close;
  const uniState = c
    ? c.keeper
      ? '<span class="state closed">Closed by keeper</span>'
      : `<span class="state react">${c.kind === KIND_SUSPEND && !m.closes.has(KIND_RESOLVE) ? 'Suspended' : 'Resolved ' + OUTCOME[m.closes.get(KIND_RESOLVE)?.outcome ?? 1]} by Reactive</span>`
    : w
      ? '<span class="state stale">Still open · stale</span>'
      : '<span class="state open">Open</span>';
  const uniEvents = kinds
    .filter((k) => m.closes.has(k))
    .map((k) => {
      const cl = m.closes.get(k)!;
      const what = cl.keeper ? `<b>adminClose</b> (keeper)` : `<b>${k === KIND_SUSPEND ? 'Suspended' : 'Resolved'}</b> remote`;
      return evRow(rel(cl, w), `${what}<br/><span class="faint">${cl.keeper ? 'keeper finally closed the mirror' : 'callback from the Reactive contract'}</span>`, 'uni', cl.tx, cl.keeper ? 'bad' : 'react');
    })
    .join('');
  const empty = (s: string) => `<p class="empty">${s}</p>`;
  return `<section class="container flow">
    <div class="card ${m.reports.size ? 'lit-good' : ''}">
      <div class="card-head"><div><div class="card-title"><span class="chain-logo base">B</span>Base Sepolia</div><div class="card-sub">home chain · OutcomeOracle + market</div></div>${homeState}</div>
      <div class="events">${baseEvents || empty('No report yet.')}</div>
    </div>
    <div class="arrow ${m.relayed.size ? 'lit' : ''}">${ICON.arrow}</div>
    <div class="card ${m.relayed.size ? 'lit-react' : ''}">
      <div class="card-head"><div><div class="card-title"><span class="chain-logo lasna">R</span>Reactive Lasna</div><div class="card-sub">LastCallReactive · subscribed to Reported</div></div>${lasnaState}</div>
      <div class="events">${lasnaEvents || empty('Listening for the oracle event.')}</div>
    </div>
    <div class="arrow ${m.closes.size ? 'lit' : ''}">${ICON.arrow}</div>
    <div class="card ${c ? (c.keeper ? '' : 'lit-react') : w ? 'lit-warn' : ''}">
      <div class="card-head"><div><div class="card-title"><span class="chain-logo uni">U</span>Unichain Sepolia</div><div class="card-sub">mirror market · accepts bets until closed</div></div>${uniState}</div>
      <div class="events">${uniEvents || empty(w ? 'Mirror has not heard the result yet.' : 'Taking bets.')}</div>
    </div>
  </section>`;
}

function bets(m: Market | undefined) {
  if (!m) return '';
  const v = view(m);
  const rows = m.bets
    .map((b) => {
      const name = roles[b.bettor] ?? short(b.bettor);
      const afterS = v.whistle ? b.ts - v.whistle.at : undefined;
      const when =
        afterS === undefined ? '<span class="faint">before the whistle</span>' : afterS < 0 ? `<span class="faint">${-afterS}s before the whistle</span>` : `<span class="side-no">${afterS === 0 ? 'same second as' : afterS + 's after'} the whistle</span>`;
      let status = '<span class="tag good">valid</span>';
      if (m.voided.has(b.index)) status = '<span class="tag warn">voided · refunded</span>';
      else if (v.cutoff !== undefined && b.ts + m.delta >= v.cutoff)
        status = m.voidEnabled ? '<span class="tag warn">in stale window → will be voided</span>' : '<span class="tag bad">late bet · counts (no void)</span>';
      const cl = m.claims.get(b.bettor);
      const pnl = cl ? cl.payout - b.amount : undefined;
      const pnlCell = pnl === undefined ? '<span class="faint">–</span>' : `<span class="${pnl > 0 ? 'pnl-pos' : pnl < 0 ? 'pnl-neg' : 'faint'}">${pnl > 0 ? '+' : ''}${fmt(pnl)}</span>`;
      return `<tr class="row${fresh(`bet:${b.tx}:${b.index}`)}"><td><span class="who">${avatar(b.bettor)}${esc(name)}</span></td>
        <td class="${b.side === 1 ? 'side-yes' : 'side-no'}">${b.side === 1 ? 'YES' : 'NO'}</td>
        <td class="num">${fmt(b.amount)}</td><td>${when}</td><td>${status}</td>
        <td class="num">${cl ? fmt(cl.payout) : '<span class="faint">–</span>'}</td><td class="num">${pnlCell}</td>
        <td>${txLink('uni', b.tx)}</td></tr>`;
    })
    .join('');
  const settled = m.settled
    ? `settled · ${m.settled.voidedCount} bet(s) voided (${fmt(m.settled.voidedAmount)} mUSDC refunded) ${txLink('uni', m.settled.tx)}`
    : 'parimutuel pool · mUSDC';
  return `<section class="container section">
    <div class="section-head"><h2>Bets on the Unichain mirror</h2><p>${settled}</p></div>
    <table><thead><tr><th>Bettor</th><th>Side</th><th>Stake</th><th>Placed</th><th>Status</th><th>Payout</th><th>P&amp;L</th><th>Tx</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8" class="faint">No bets yet.</td></tr>'}</tbody></table>
  </section>`;
}

interface Stat { p50: number; p95: number; max: number; n: number }
interface Results {
  loops: number;
  latency: Record<string, { wallMs: Stat; chainS: Stat; exposed: Stat }>;
  histogram: { from: number; count: number }[];
  ablation: { mode: string; rounds: number; included: number; voided: number; sniperPnl: number; alicePnl: number; windowP50: number }[];
}

function resultsSection() {
  if (!results || !results.loops) return '';
  const r = results;
  const max = Math.max(...r.histogram.map((h) => h.count));
  const lat = (k: string) => {
    const s = r.latency[k];
    return `<div class="stat"><h3>${k === 'SUSPEND' ? 'Suspend' : 'Resolve'} loop · p50</h3>
      <div class="big">${(s.wallMs.p50 / 1000).toFixed(2)}<small>s</small></div>
      <div class="row"><span>p95</span><span class="mono">${(s.wallMs.p95 / 1000).toFixed(2)} s</span></div>
      <div class="row"><span>max</span><span class="mono">${(s.wallMs.max / 1000).toFixed(2)} s</span></div>
      <div class="row"><span>chain-side p50</span><span class="mono">${s.chainS.p50} s</span></div>
      <div class="row"><span>exposed Unichain blocks p50</span><span class="mono">${s.exposed.p50}</span></div></div>`;
  };
  const names: Record<string, string> = { M0: 'No protection (keeper, 15 s)', M1: 'Reactive only', M2: 'LastCall: Reactive + void' };
  const abl = r.ablation
    .map((a) => `<tr><td><b>${a.mode}</b> <span class="muted">${names[a.mode]}</span></td><td class="num">${a.included}/${a.rounds}</td><td class="num">${a.voided}/${a.included}</td>
      <td class="num ${a.sniperPnl > 0 ? 'pnl-neg' : 'pnl-pos'}">${a.sniperPnl > 0 ? '+' : ''}${fmt(a.sniperPnl)}</td><td class="num">${a.alicePnl > 0 ? '+' : ''}${fmt(a.alicePnl)}</td></tr>`)
    .join('');
  return `<section class="container section">
    <div class="section-head"><h2>Measured on testnet</h2><p>${r.loops} full loops Base → Lasna → Unichain · sniper ablation, 10 rounds per mode</p></div>
    <div class="results">
      ${lat('SUSPEND')}${lat('RESOLVE')}
      <div class="stat"><h3>Stale window distribution (250 ms buckets)</h3>
        <div class="hist">${r.histogram.map((h) => `<div style="height:${Math.max(3, (h.count / max) * 100)}%"><span>${h.count}</span></div>`).join('')}</div>
        <div class="hist-axis">${r.histogram.map((h) => `<span>${(h.from / 1000).toFixed(2)}</span>`).join('')}</div>
      </div>
    </div>
    <div class="section" style="margin-top:16px"><table class="abl"><thead><tr><th>Mode</th><th>Sniper bet landed</th><th>Voided</th><th>Sniper P&amp;L / round</th><th>Alice P&amp;L / round</th></tr></thead><tbody>${abl}</tbody></table></div>
  </section>`;
}

const app = document.getElementById('app')!;
const SLOTS = ['topbar', 'hero', 'flow', 'bets', 'results', 'footer'] as const;
const slots = Object.fromEntries(
  SLOTS.map((name) => {
    const el = document.createElement('div');
    app.appendChild(el);
    return [name, { el, html: '' }];
  }),
) as unknown as Record<(typeof SLOTS)[number], { el: HTMLElement; html: string }>;

/** Each section is replaced only when its own markup changes; the ' fresh' marker does not count as a change. */
function patch(name: (typeof SLOTS)[number], html: string) {
  const slot = slots[name];
  const key = html.replaceAll(' fresh', '');
  if (key === slot.html) return;
  slot.el.innerHTML = html;
  slot.html = key;
}

function render() {
  const m = current ? markets.get(current) : undefined;
  patch('topbar', topbar());
  patch('hero', hero(m));
  patch('flow', flow(m));
  patch('bets', bets(m));
  patch('results', resultsSection());
  patch('footer', `<footer class="container footer"><span>LastCall · Reactive Omni Buildathon · MIT</span><span>github.com/erdemasik001/lastcall</span></footer>`);
  for (const k of ['base', 'lasna', 'uni'] as ChainKey[]) {
    const el = document.getElementById(`head-${k}`);
    const text = heads[k] === undefined ? '…' : '#' + heads[k]!.toLocaleString('en-US');
    if (el && el.textContent !== text) el.textContent = text;
  }
  tickClock();
}

const isReplay = (m: Market) => featured !== null && m.id.toLowerCase() === featured.id.toLowerCase() && !!view(m).whistle;

const setText = (el: HTMLElement, t: string) => { if (el.textContent !== t) el.textContent = t; };

/** The big clock: counts live while the home chain has reported and the mirror is still open. */
function tickClock() {
  const el = document.getElementById('clock');
  if (!el) return;
  const m = current ? markets.get(current) : undefined;
  const v = m && view(m);
  const value = document.getElementById('clock-value')!;
  const label = document.getElementById('clock-label')!;
  const note = document.getElementById('clock-note')!;
  const bar = document.getElementById('clock-bar')!;
  let cls = 'idle';
  let secs = 0;
  if (v?.whistle && !v.close) {
    cls = 'live';
    secs = Math.max(0, Date.now() - whistleMs(v.whistle)) / 1000;
    setText(label, 'Stale window · mirror still open');
    setText(note, 'Result is public on Base. Unichain is still taking bets.');
  } else if (v?.whistle && v.close) {
    cls = v.close.keeper ? 'keeper' : 'closed';
    secs = Math.max(0, v.close.seen - whistleMs(v.whistle)) / 1000;
    setText(label, v.close.keeper ? 'Closed by a keeper after' : 'Closed by Reactive after');
    const chain = v.close.blockTs !== undefined ? ` · ${v.close.blockTs - v.whistle.at} s chain-side` : '';
    setText(note, v.close.keeper
      ? `Without Reactive the mirror stayed open${chain}.`
      : `Base → Lasna → Unichain${chain}${isReplay(m!) ? ' · recorded round' : ''}`);
  } else {
    setText(label, 'Stale window');
    setText(note, m ? 'Market open on both chains. Waiting for the oracle on Base.' : 'Waiting for a market.');
  }
  if (el.className !== `clock ${cls}`) el.className = `clock ${cls}`;
  const text = secs.toFixed(3);
  if (value.firstChild?.textContent !== text) value.innerHTML = `${text}<small>s</small>`;
  bar.style.width = `${Math.min(100, (secs / (cls === 'keeper' || secs > 4 ? 16 : 4)) * 100)}%`;
}

// ---------- boot ----------
async function boot() {
  const cfg = (await (await fetch('config.json')).json()) as {
    deployments: { baseSepolia: { oracle: Hex }; unichainSepolia: { market: Hex }; lasna: { reactive: Hex } };
    roles: Record<string, string>;
    rpc: Record<ChainKey, string>;
    featured: Featured | null;
    chunk?: Record<ChainKey, number>;
    pollMs?: Record<ChainKey, number>;
  };
  roles = cfg.roles;
  if (cfg.pollMs) POLL_MS = cfg.pollMs;
  if (cfg.chunk) CHUNK = { base: BigInt(cfg.chunk.base), uni: BigInt(cfg.chunk.uni), lasna: BigInt(cfg.chunk.lasna) };
  clients = { base: client(cfg.rpc.base), uni: client(cfg.rpc.uni), lasna: client(cfg.rpc.lasna) };
  fetch('results.json').then((r) => r.json()).then((r) => ((results = r as Results), render()), () => {});
  const sources: Source[] = [
    { key: 'base', addresses: [cfg.deployments.baseSepolia.oracle], abi: oracleAbi, from: null },
    { key: 'lasna', addresses: [cfg.deployments.lasna.reactive], abi: rcAbi, from: null },
    { key: 'uni', addresses: [cfg.deployments.unichainSepolia.market], abi: marketAbi, from: null },
  ];
  const f = cfg.featured;
  if (f && (!pinned || pinned.toLowerCase() === f.id.toLowerCase())) {
    replaying = true;
    Promise.all(sources.map((src) => replay(src, f)))
      .then(() => {
        const m = markets.get(f.id);
        const w = m && view(m).whistle;
        const c = m && view(m).close;
        // Unichain timestamps are whole seconds; use the harness's measured wall-clock window for this round.
        if (w && c && w.tsMs !== undefined) c.seen = w.tsMs + f.windowMs;
        featured = f;
      }, () => {
        /* replay is a nicety: the live view still works without it */
      })
      .finally(() => ((replaying = false), render()));
  }
  for (const s of sources) {
    const loop = async () => {
      let wait = POLL_MS[s.key];
      try {
        await poll(s);
        render();
      } catch {
        wait = 2000; // transient RPC error or rate limit: back off, then try again
      }
      setTimeout(loop, wait);
    };
    void loop();
  }
  const frame = () => (tickClock(), requestAnimationFrame(frame));
  requestAnimationFrame(frame);
  render();
}

void boot();
