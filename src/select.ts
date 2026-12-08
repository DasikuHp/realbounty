import type { Bounty } from "./types.js";

export interface SelectFlags {
  all: boolean;
  onlyNew: boolean;
  minStars: number;
  min: number;
  sort: "score" | "value" | "stars" | "fresh";
  limit: number;
}

/** Cheap filters that need no verified amount: spam, already-seen (--new), repo stars. */
export function preselect(ranked: Bounty[], f: Pick<SelectFlags, "all" | "onlyNew" | "minStars">, seen: Set<string>): Bounty[] {
  let pool = f.all ? ranked : ranked.filter((b) => !b.spam);
  if (f.onlyNew) pool = pool.filter((b) => !seen.has(b.url));
  if (f.minStars > 0) pool = pool.filter((b) => (b.stars ?? 0) >= f.minStars);
  return pool;
}

/** Drops already-awarded bounties, then amount filter, ordering and row cap; runs after funder comments are read. */
export function finalize(pool: Bounty[], f: Pick<SelectFlags, "all" | "min" | "sort" | "limit">): Bounty[] {
  const open = f.all ? pool : pool.filter((b) => !b.taken);
  const rows = f.min > 0 ? open.filter((b) => (b.amount?.value ?? 0) >= f.min) : [...open];
  if (f.sort === "stars") rows.sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1));
  else if (f.sort === "value") rows.sort((a, b) => (b.amount?.value ?? -1) - (a.amount?.value ?? -1));
  else if (f.sort === "fresh") rows.sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
  return rows.slice(0, f.limit);
}

/**
 * Repos below this many stars are hidden by default. A funder bot's announcement shows a reward was
 * posted, not that anyone will pay it, and on a near-starless repo that is all there is to go on.
 */
export const DEFAULT_MIN_STARS = 50;

/** The star floor to apply: the user's `--min-stars` if given, else the default once stars are known. */
export function resolveMinStars(explicit: number | undefined, authed: boolean): number {
  return explicit ?? (authed ? DEFAULT_MIN_STARS : 0);
}
