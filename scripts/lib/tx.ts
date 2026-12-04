import type { Abi, Address, Hex, TransactionReceipt } from 'viem';
import { CHAINS, publicClient, type ChainKey } from './chains.js';
import { sleep } from './config.js';
import { account, walletClient, type Role } from './wallets.js';

export interface WriteParams {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
}

/**
 * Gas estimate with a short retry on reverts. Load-balanced RPCs (public and Alchemy alike) can route the
 * estimate to a node that has not yet seen the state our previous receipt confirmed, which looks like a revert.
 * A genuine revert still throws after ~4 s.
 */
async function estimateGas(key: ChainKey, role: Role, p: WriteParams): Promise<bigint> {
  for (let attempt = 0; ; attempt++) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return await publicClient(key).estimateContractGas({ ...p, account: account(role) } as any);
    } catch (e) {
      if (attempt >= 10 || !/revert/i.test((e as Error).message)) throw e;
      await sleep(400);
    }
  }
}

/**
 * Sends a contract write without waiting for the receipt. Gas is estimated first and passed explicitly, so a
 * failed estimate never consumes a nonce from viem's nonceManager (which would leave a gap and a stuck tx).
 */
export async function sendWrite(key: ChainKey, role: Role, p: WriteParams): Promise<Hex> {
  const gas = ((await estimateGas(key, role, p)) * 13n) / 10n + 10_000n;
  const w = walletClient(key, role);
  // Lasna's RPC sometimes suggests a 0 priority fee, which the node then rejects ("gas tip cap 0, minimum needed 1").
  const tip = key === 'lasna' ? { maxPriorityFeePerGas: 1_000_000_000n } : {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return w.writeContract({ ...p, ...tip, gas, chain: CHAINS[key].chain, account: account(role) } as any);
}

export async function waitReceipt(key: ChainKey, hash: Hex, what = 'tx'): Promise<TransactionReceipt> {
  const r = await publicClient(key).waitForTransactionReceipt({ hash, pollingInterval: 250, timeout: 120_000 });
  if (r.status !== 'success') throw new Error(`${what} reverted on ${key}: ${hash}`);
  return r;
}

/** Contract write + successful receipt. */
export async function write(key: ChainKey, role: Role, p: WriteParams): Promise<TransactionReceipt> {
  const hash = await sendWrite(key, role, p);
  return waitReceipt(key, hash, p.functionName);
}

export async function sendValue(key: ChainKey, role: Role, to: Address, value: bigint): Promise<TransactionReceipt> {
  const w = walletClient(key, role);
  const hash = await w.sendTransaction({ to, value, chain: CHAINS[key].chain, account: account(role) });
  return waitReceipt(key, hash, 'transfer');
}
