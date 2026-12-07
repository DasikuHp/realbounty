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

/** Amount filter, ordering and row cap; runs after funder amounts are attached. */
export function finalize(pool: Bounty[], f: Pick<SelectFlags, "min" | "sort" | "limit">): Bounty[] {
  const rows = f.min > 0 ? pool.filter((b) => (b.amount?.value ?? 0) >= f.min) : [...pool];
  if (f.sort === "stars") rows.sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1));
  else if (f.sort === "value") rows.sort((a, b) => (b.amount?.value ?? -1) - (a.amount?.value ?? -1));
  else if (f.sort === "fresh") rows.sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
  return rows.slice(0, f.limit);
}
