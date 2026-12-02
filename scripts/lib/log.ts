const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const wrap = (code: number) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);

export const c = {
  dim: wrap(2),
  bold: wrap(1),
  red: wrap(31),
  green: wrap(32),
  yellow: wrap(33),
  blue: wrap(34),
  magenta: wrap(35),
  cyan: wrap(36),
};

function stamp(): string {
  return c.dim(new Date().toISOString().slice(11, 23));
}

export const log = {
  info: (...a: unknown[]) => console.log(stamp(), ...a),
  ok: (...a: unknown[]) => console.log(stamp(), c.green('✔'), ...a),
  warn: (...a: unknown[]) => console.log(stamp(), c.yellow('!'), ...a),
  err: (...a: unknown[]) => console.error(stamp(), c.red('✘'), ...a),
};

export function short(hex: string, n = 6): string {
  return hex.length <= 2 + 2 * n ? hex : `${hex.slice(0, 2 + n)}…${hex.slice(-4)}`;
}

/** Percentile (nearest-rank) of a numeric array. */
export function pct(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}
