import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./cache.js";

const FILE = () => join(stateDir(), "seen.json");

export function loadSeen(): Set<string> {
  try {
    const { urls } = JSON.parse(readFileSync(FILE(), "utf8"));
    return new Set<string>(urls);
  } catch {
    return new Set<string>();
  }
}

export function saveSeen(urls: Iterable<string>): void {
  try {
    writeFileSync(FILE(), JSON.stringify({ at: Date.now(), urls: [...urls] }));
  } catch {
    /* best-effort */
  }
}

/** Split rows into those not seen before and the rest, given a seen-set. */
export function splitNew<T extends { url: string }>(rows: T[], seen: Set<string>): { fresh: T[]; known: T[] } {
  const fresh: T[] = [], known: T[] = [];
  for (const b of rows) (seen.has(b.url) ? known : fresh).push(b);
  return { fresh, known };
}

/** Record the given rows as seen (merged with prior state). */
export function remember(rows: { url: string }[]): void {
  const seen = loadSeen();
  for (const b of rows) seen.add(b.url);
  saveSeen(seen);
}
