import type { Bounty } from "./types.js";
import type { Gql } from "./github.js";
import { REPO_NAME } from "./github.js";
import { cacheGet, cacheSet } from "./cache.js";
import { cmpBounty } from "./score.js";

const PAYOUT_TTL = 24 * 60 * 60 * 1000; // 24h
const BATCH = 20;

/** Issues in a repo where Algora's bot posted "@user has been awarded **$N**": bounties that were really paid. */
const awardedQuery = (repo: string) => `repo:${repo} is:issue commenter:app/algora-pbc "has been awarded" in:comments`;

/** How many bounties each repo has actually paid out: one GraphQL request per 20 repos, cached for a day. */
export async function fetchPayouts(repos: string[], gql: Gql): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const need: string[] = [];
  for (const r of repos) {
    const cached = cacheGet<number>("paid:" + r, PAYOUT_TTL);
    if (cached !== null) out.set(r, cached);
    else if (REPO_NAME.test(r)) need.push(r);
  }
  for (let i = 0; i < need.length; i += BATCH) {
    const chunk = need.slice(i, i + BATCH);
    const parts = chunk.map((r, j) => `p${j}:search(type:ISSUE,first:1,query:${JSON.stringify(awardedQuery(r))}){issueCount}`);
    let data: Record<string, any> | undefined;
    try {
      data = (await gql(`query{${parts.join(" ")}}`)).data;
    } catch (e) {
      process.stderr.write(`warning: payout history lookup failed (${(e as Error).message.split("\n")[0]})\n`);
    }
    chunk.forEach((r, j) => {
      const count = data?.[`p${j}`]?.issueCount;
      if (typeof count !== "number") return;
      out.set(r, count);
      cacheSet("paid:" + r, count);
    });
  }
  return out;
}

/**
 * Attach each Algora-funded bounty's repo payout history, then re-rank. An announced reward says
 * what was promised; past payouts say whether this funder keeps the promise.
 */
export async function enrichPayouts(bounties: Bounty[], gql: Gql): Promise<Bounty[]> {
  const funded = bounties.filter((b) => !b.spam && b.funder === "algora");
  const paid = await fetchPayouts([...new Set(funded.map((b) => b.repo))], gql);
  for (const b of funded) {
    const n = paid.get(b.repo);
    if (n === undefined) continue;
    b.paid = n;
    if (n >= 10) { b.score += 12; b.reasons.push(`${n} bounties paid in this repo`); }
    else if (n >= 3) { b.score += 8; b.reasons.push(`${n} bounties paid in this repo`); }
    else if (n >= 1) { b.score += 5; b.reasons.push(`${n} bounty paid in this repo`); }
    else { b.score -= 6; b.reasons.push("no bounty ever paid in this repo"); }
  }
  return [...bounties].sort(cmpBounty);
}
