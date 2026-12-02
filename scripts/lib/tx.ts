import type { Abi, Address, Hex, TransactionReceipt } from 'viem';
import { CHAINS, publicClient, type ChainKey } from './chains.js';
import { account, walletClient, type Role } from './wallets.js';

export interface WriteParams {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
}

/** Sends a contract write without waiting for the receipt. */
export async function sendWrite(key: ChainKey, role: Role, p: WriteParams): Promise<Hex> {
  const w = walletClient(key, role);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return w.writeContract({ ...p, chain: CHAINS[key].chain, account: account(role) } as any);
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
