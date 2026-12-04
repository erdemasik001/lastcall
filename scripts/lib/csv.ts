import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT, writeText } from './config.js';

export type Row = Record<string, string | number | boolean | bigint | undefined | null>;

const cell = (v: Row[string]) => {
  if (v === undefined || v === null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Writes rows as CSV with a fixed column order (missing values become empty cells). */
export function writeCsv(relPath: string, columns: readonly string[], rows: Row[]): string {
  const lines = [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))];
  return writeText(relPath, lines.join('\n') + '\n');
}

/** Minimal CSV reader for files written by `writeCsv` (no embedded newlines). */
export function readCsv(relPath: string): Record<string, string>[] {
  const p = resolve(ROOT, relPath);
  if (!existsSync(p)) return [];
  const [head, ...lines] = readFileSync(p, 'utf8').trim().split('\n');
  if (!head) return [];
  const cols = head.split(',');
  return lines.filter(Boolean).map((line) => {
    const vals: string[] = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') (cur += '"'), i++;
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') vals.push(cur), (cur = '');
      else cur += ch;
    }
    vals.push(cur);
    return Object.fromEntries(cols.map((c, i) => [c, vals[i] ?? '']));
  });
}
