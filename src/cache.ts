import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

/** Small TTL JSON cache so repeated runs don't burn the search rate limit. */
function cacheDir(): string {
  return process.env.REALBOUNTY_CACHE
    ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "realbounty");
}

function pathFor(key: string): string {
  const safe = key.replace(/[^a-z0-9_.-]/gi, "_").slice(0, 180);
  return join(cacheDir(), `${safe}.json`);
}

export function cacheGet<T>(key: string, ttlMs: number): T | null {
  try {
    const p = pathFor(key);
    if (!existsSync(p)) return null;
    const { at, value } = JSON.parse(readFileSync(p, "utf8"));
    if (Date.now() - at > ttlMs) return null;
    return value as T;
  } catch {
    return null;
  }
}

export function cacheSet<T>(key: string, value: T): void {
  try {
    mkdirSync(cacheDir(), { recursive: true });
    writeFileSync(pathFor(key), JSON.stringify({ at: Date.now(), value }));
  } catch {
    /* cache is best-effort */
  }
}

/** Fallback dir for watch state when XDG_STATE_HOME is unset. */
export function stateDir(): string {
  const d = process.env.REALBOUNTY_STATE
    ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "realbounty");
  try { mkdirSync(d, { recursive: true }); } catch { return tmpdir(); }
  return d;
}
