import { parseAmount } from "./score.js";
import type { Amount } from "./types.js";

export interface Comment { user?: { login?: string; type?: string }; body?: string }

/**
 * Bots that post a funded reward on an issue. A comment only counts when it comes from the
 * exact bot account (GitHub type "Bot") and matches that bot's announcement format; group 1
 * of `announce` is the amount. Anything looser lets any user fake a "verified" reward.
 */
const FUNDERS: { name: string; login: string; announce: RegExp; combine: "last" | "sum" }[] = [
  // "## 💎 $15 bounty [• Flyde](https://algora.io/flydelabs)" — re-posted when the bounty changes.
  { name: "algora", login: "algora-pbc[bot]", announce: /^##\s*💎\s*(.+?)\s+bounty\b/m, combine: "last" },
  // "@user created a $20.00 reward using [Opire](https://opire.dev)" — one comment per reward.
  { name: "opire", login: "opirebot[bot]", announce: /created a (\S+) reward using/, combine: "sum" },
];

/** Find the authoritative (funder-posted) reward on an issue, if any. */
export function parseFunderAmount(comments: Comment[]): { amount: Amount; funder: string } | null {
  for (const f of FUNDERS) {
    const amounts: Amount[] = [];
    for (const c of comments) {
      if (c.user?.type !== "Bot" || c.user.login?.toLowerCase() !== f.login) continue;
      const m = f.announce.exec(c.body ?? "");
      const amt = m && parseAmount(m[1], "funder");
      if (amt) amounts.push(amt);
    }
    if (!amounts.length) continue;
    const last = amounts[amounts.length - 1];
    if (f.combine === "last") return { amount: last, funder: f.name };
    const value = amounts.reduce((sum, a) => sum + a.value, 0);
    return { amount: { ...last, value, raw: `${last.currency}${value}` }, funder: f.name };
  }
  return null;
}
