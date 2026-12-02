import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Abi, AbiEvent } from 'viem';
import { ROOT } from './config.js';

const cache = new Map<string, Abi>();

/** Loads an ABI from Foundry's build output: out/<File>.sol/<Contract>.json (run `forge build` first). */
export function loadAbi(contract: string, file = `${contract}.sol`): Abi {
  const key = `${file}:${contract}`;
  let abi = cache.get(key);
  if (!abi) {
    const p = resolve(ROOT, 'out', file, `${contract}.json`);
    try {
      abi = JSON.parse(readFileSync(p, 'utf8')).abi as Abi;
    } catch {
      throw new Error(`ABI not found at out/${file}/${contract}.json — run \`forge build\` first`);
    }
    cache.set(key, abi);
  }
  return abi;
}

/** Returns the event fragment `name` from an ABI. */
export function eventOf(abi: Abi, name: string): AbiEvent {
  const ev = abi.find((x): x is AbiEvent => x.type === 'event' && x.name === name);
  if (!ev) throw new Error(`event ${name} not found in ABI`);
  return ev;
}
