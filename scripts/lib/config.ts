import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repo root (scripts/lib → ../..). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function str(name: string, fallback = ''): string {
  const v = process.env[name];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
}

function num(name: string, fallback: number): number {
  const v = str(name);
  if (v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`env ${name} is not a number: "${v}"`);
  return n;
}

/** Typed view of `.env` with defaults from the plan (Section 3.1 / 5). */
export const env = {
  BASE_SEPOLIA_RPC: str('BASE_SEPOLIA_RPC', 'https://sepolia.base.org'),
  UNICHAIN_SEPOLIA_RPC: str('UNICHAIN_SEPOLIA_RPC', 'https://sepolia.unichain.org'),
  LASNA_RPC: str('LASNA_RPC', 'https://lasna-rpc.rnk.dev/'),
  ETH_SEPOLIA_RPC: str('ETH_SEPOLIA_RPC', 'https://ethereum-sepolia-rpc.publicnode.com'),
  POLL_MS: num('POLL_MS', 150),
  ROUNDS: num('ROUNDS', 50),
  SNIPER_ROUNDS: num('SNIPER_ROUNDS', 10),
  KEEPER_DELAY_S: num('KEEPER_DELAY_S', 15),
  DELTA_S: num('DELTA_S', 1),
  CALLBACK_GAS_LIMIT: num('CALLBACK_GAS_LIMIT', 300_000),
};

/** Returns a required env var or throws without echoing any secret value. */
export function requireEnv(name: string): string {
  const v = str(name);
  if (!v) throw new Error(`Missing required env var ${name} (see .env.example)`);
  return v;
}

export function readJson<T = unknown>(relPath: string): T {
  const p = resolve(ROOT, relPath);
  if (!existsSync(p)) throw new Error(`File not found: ${relPath}`);
  return JSON.parse(readFileSync(p, 'utf8')) as T;
}

export function writeText(relPath: string, content: string): string {
  const p = resolve(ROOT, relPath);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  return p;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
