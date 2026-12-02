import { createWalletClient, http, nonceManager, type Account, type WalletClient } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { CHAINS, type ChainKey } from './chains.js';
import { requireEnv } from './config.js';

/** Mnemonic index → role (Section 3.4). */
export const ROLES = { deployer: 0, alice: 1, bob: 2, sniper: 3 } as const;
export type Role = keyof typeof ROLES;

const accounts = new Map<number, Account>();

export function account(role: Role | number): Account {
  const index = typeof role === 'number' ? role : ROLES[role];
  let a = accounts.get(index);
  if (!a) {
    // nonceManager: sequential txs from one account don't race a lagging RPC's pending nonce.
    a = mnemonicToAccount(requireEnv('MNEMONIC'), { addressIndex: index, nonceManager });
    accounts.set(index, a);
  }
  return a;
}

export function walletClient(key: ChainKey, role: Role | number): WalletClient {
  const info = CHAINS[key];
  return createWalletClient({
    account: account(role),
    chain: info.chain,
    transport: http(info.rpc, { retryCount: 2, timeout: 15_000 }),
  });
}
