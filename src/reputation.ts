import type { Bounty } from "./types.js";

export interface RepoMeta {
  full_name: string;
  stargazers_count: number;
  archived: boolean;
  fork: boolean;
  created_at: string;
  pushed_at: string;
}

const DAY = 86_400_000;
/** Below this age a low-star repo is treated as a farm. */
const YOUNG_REPO_DAYS = 120;
/**
 * What a repo needs before "many bounty issues" stops counting against it: both a large audience
 * and at least a year of history. Deliberately strict, because farms collect stars fast
 * (Ikalus1988/MisakaNet had 569 stars at 222 days old); age is the part they cannot buy.
 */
export const DENSITY_RESCUE_STARS = 1000;
export const DENSITY_RESCUE_DAYS = 365;

/**
 * Fold a repo's reputation into a bounty's score and spam flag.
 * Reputation is the strongest second line of defence against bounty farms:
 * farms are near-starless, days old, and often archived once they have served
 * their purpose. Real projects that fund work have history and an audience.
 */
export function applyReputation(b: Bounty, meta: RepoMeta | undefined): void {
  if (!meta) return;
  b.stars = meta.stargazers_count;
  b.archived = meta.archived;
  b.repoCreatedAt = meta.created_at;
  b.repoPushedAt = meta.pushed_at;

  const ageDays = (Date.now() - new Date(meta.created_at).getTime()) / DAY;
  const idleDays = (Date.now() - new Date(meta.pushed_at).getTime()) / DAY;

  // A repo hidden only for posting many bounties is un-hidden once it shows a real audience and history.
  if (b.densityOnly && !meta.archived && meta.stargazers_count >= DENSITY_RESCUE_STARS && ageDays >= DENSITY_RESCUE_DAYS) {
    b.spam = false; b.densityOnly = false; b.score += 100;
    b.reasons = b.reasons.filter((r) => !r.startsWith("farm:"));
    b.reasons.push("many bounties, established repo");
  }

  if (meta.archived) { b.spam = true; b.score -= 100; b.reasons.push("repo archived"); }

  // Strong trust from a real audience.
  if (meta.stargazers_count >= 2000) { b.score += 20; b.reasons.push(`${meta.stargazers_count} stars`); }
  else if (meta.stargazers_count >= 300) { b.score += 10; b.reasons.push(`${meta.stargazers_count} stars`); }
  else if (meta.stargazers_count >= 50) { b.score += 4; b.reasons.push(`${meta.stargazers_count} stars`); }

  // Farm shape: brand-new repo, almost no audience. Hide it.
  if (ageDays < YOUNG_REPO_DAYS && meta.stargazers_count < 50 && !b.spam) {
    b.spam = true; b.score -= 100;
    b.reasons.push(`farm: ${Math.round(ageDays)}d-old repo, ${meta.stargazers_count} stars`);
  }
  // Softer low-trust: young and small but not clearly a farm.
  else if (ageDays < 180 && meta.stargazers_count < 200) {
    b.score -= 8; b.reasons.push("young, low-audience repo");
  }

  if (idleDays > 365) { b.score -= 6; b.reasons.push(`repo idle ${Math.round(idleDays / 30)}mo`); }
}
