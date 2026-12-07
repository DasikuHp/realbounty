import type { Bounty } from "./types.js";
import type { RepoMeta } from "./reputation.js";
import type { Gql } from "./github.js";
import { applyReputation } from "./reputation.js";
import { cacheGet, cacheSet } from "./cache.js";
import { cmpBounty } from "./score.js";

const REPUTATION_TTL = 6 * 60 * 60 * 1000; // 6h
const BATCH = 50;
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;
const FIELDS = "nameWithOwner stargazerCount isArchived isFork createdAt pushedAt";

function repoQuery(repos: string[]): string {
  const parts = repos.map((r, i) => {
    const [owner, name] = r.split("/");
    return `r${i}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${FIELDS}}`;
  });
  return `query{${parts.join(" ")}}`;
}

/** Fetch repo reputation for many repos: one GraphQL request per 50, with a 6h cache. */
export async function fetchRepoMeta(repos: string[], gql: Gql): Promise<Map<string, RepoMeta>> {
  const out = new Map<string, RepoMeta>();
  const need: string[] = [];
  for (const r of repos) {
    const cached = cacheGet<RepoMeta>("repo:" + r, REPUTATION_TTL);
    if (cached) out.set(r, cached);
    else if (REPO_NAME.test(r)) need.push(r);
  }
  for (let i = 0; i < need.length; i += BATCH) {
    const chunk = need.slice(i, i + BATCH);
    let data: Record<string, any> | undefined;
    try {
      data = (await gql(repoQuery(chunk))).data;
    } catch (e) {
      process.stderr.write(`warning: repo reputation lookup failed (${(e as Error).message.split("\n")[0]})\n`);
    }
    chunk.forEach((r, j) => {
      const it = data?.[`r${j}`];
      if (!it) return; // deleted, private or renamed away: no reputation to apply
      const meta: RepoMeta = {
        full_name: r,
        stargazers_count: it.stargazerCount ?? 0,
        archived: !!it.isArchived,
        fork: !!it.isFork,
        created_at: it.createdAt,
        pushed_at: it.pushedAt ?? it.createdAt,
      };
      out.set(r, meta);
      cacheSet("repo:" + r, meta);
    });
  }
  return out;
}

/** Apply repo reputation to every bounty that is still a candidate (or only suspected by density), then re-rank. */
export async function enrichReputation(bounties: Bounty[], gql: Gql): Promise<Bounty[]> {
  const repos = [...new Set(bounties.filter((b) => !b.spam || b.densityOnly).map((b) => b.repo))];
  const meta = await fetchRepoMeta(repos, gql);
  for (const b of bounties) applyReputation(b, meta.get(b.repo));
  return [...bounties].sort(cmpBounty);
}
