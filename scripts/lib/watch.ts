import type { AbiEvent, Address, Hex, PublicClient } from 'viem';
import { sleep } from './config.js';

export interface LogHit {
  blockNumber: bigint;
  blockTimestamp: bigint;
  /** Millisecond block timestamp if the RPC exposes `timestampMs` (Base Sepolia does, 200ms granularity). */
  blockTimestampMs?: bigint;
  txHash: Hex;
  logIndex: number;
  /** `Date.now()` at the moment the log was first observed by this poller. */
  wallMs: number;
  args: Record<string, unknown>;
}

export interface WaitForLogOpts {
  client: PublicClient;
  address: Address;
  event: AbiEvent;
  /** Indexed-argument filter, e.g. `{ id: 42n }`. */
  args?: Record<string, unknown>;
  /** Extra predicate on decoded args (for non-indexed fields). */
  match?: (args: Record<string, unknown>) => boolean;
  fromBlock: bigint;
  pollMs: number;
  timeoutMs: number;
  /** Called synchronously the moment a matching log is seen, before any follow-up RPC (e.g. to fire a tx). */
  onFound?: (log: { txHash: Hex; blockNumber: bigint; args: Record<string, unknown> }) => void;
}

/**
 * Block timestamp plus the non-standard `timestampMs` field when the RPC provides it.
 * Retries briefly: load-balanced public RPCs may serve a node that has not seen the block yet.
 */
export async function getBlockTimes(
  client: PublicClient,
  blockNumber: bigint,
): Promise<{ timestamp: bigint; timestampMs?: bigint }> {
  for (let attempt = 0; ; attempt++) {
    const raw = (await client
      .request({ method: 'eth_getBlockByNumber', params: [`0x${blockNumber.toString(16)}`, false] })
      .catch(() => null)) as { timestamp: string; timestampMs?: string } | null;
    if (raw) return { timestamp: BigInt(raw.timestamp), timestampMs: raw.timestampMs ? BigInt(raw.timestampMs) : undefined };
    if (attempt >= 20) throw new Error(`block ${blockNumber} not found after retries`);
    await sleep(250);
  }
}

export class WatchTimeout extends Error {
  constructor(what: string, ms: number) {
    super(`timed out after ${ms}ms waiting for ${what}`);
  }
}

/**
 * Polls `eth_getLogs` from `fromBlock` to `latest` every `pollMs` until a matching log appears (Section 9.1).
 * Start the watcher BEFORE sending the origin tx and take `fromBlock` = current block, so nothing is missed.
 * `wallMs` precision is ±pollMs plus RPC latency.
 */
export async function waitForLog(o: WaitForLogOpts): Promise<LogHit> {
  const deadline = Date.now() + o.timeoutMs;
  let errors = 0;
  while (Date.now() < deadline) {
    try {
      const logs = await o.client.getLogs({
        address: o.address,
        event: o.event,
        args: o.args as never,
        fromBlock: o.fromBlock,
        toBlock: 'latest',
        strict: true,
      });
      const hit = logs.find((l) => !o.match || o.match((l as { args: Record<string, unknown> }).args));
      if (hit) {
        const wallMs = Date.now();
        o.onFound?.({ txHash: hit.transactionHash!, blockNumber: hit.blockNumber!, args: (hit as { args: Record<string, unknown> }).args });
        const block = await getBlockTimes(o.client, hit.blockNumber!);
        return {
          blockNumber: hit.blockNumber!,
          blockTimestamp: block.timestamp,
          blockTimestampMs: block.timestampMs,
          txHash: hit.transactionHash!,
          logIndex: hit.logIndex!,
          wallMs,
          args: (hit as { args: Record<string, unknown> }).args,
        };
      }
    } catch (e) {
      // Transient RPC errors (429, lagging node "block range" errors) are retried until the deadline.
      if (++errors % 20 === 0) console.warn(`[watch ${o.event.name}] ${errors} RPC errors, last: ${(e as Error).message.split('\n')[0]}`);
    }
    await sleep(o.pollMs);
  }
  throw new WatchTimeout(`${o.event.name} @ ${o.address}`, o.timeoutMs);
}
