import { parseAmount } from "./score.js";
import type { Amount } from "./types.js";

export interface Comment { user?: { login?: string; type?: string }; body?: string }

/** How contested a funded bounty is, read from the funder bot's own comments. */
export interface BountyStatus {
  attempts: number; // people who told the bot they are working on it
  prs: number;      // pull requests submitted that claim the reward
  taken: boolean;   // a PR was merged or the reward was paid: nothing left to win
}

interface Funder {
  name: string;
  login: string;
  /** The bot's reward announcement; group 1 is the amount. */
  announce: RegExp;
  combine: "last" | "sum";
  /** A submitted PR claiming the reward; group 1 identifies the PR, or the comment counts as one claim. */
  claim: RegExp;
  /** The reward is gone: merged and awaiting payment, or paid. */
  taken?: RegExp;
}

/**
 * Bots that post a funded reward on an issue. A comment only counts when it comes from the
 * exact bot account (GitHub type "Bot"). Anything looser lets any user fake a "verified" reward.
 */
const FUNDERS: Funder[] = [
  {
    name: "algora", login: "algora-pbc[bot]", combine: "last",
    // "## 💎 $15 bounty [• Flyde](https://algora.io/flydelabs)" — re-posted when the bounty changes.
    // In 2023 the bot wrote "💎 **$50.00** bounty created by dm161" instead.
    announce: /^[ \t]*(?:##\s*)?💎\s*\*{0,2}(.+?)\*{0,2}\s+bounty\b/m,
    // "💡 @user submitted a [pull request](https://github.com/o/r/pull/1) that claims the bounty."
    claim: /submitted a \[pull request\]\(([^)]+)\) that claims the bounty/,
    // "🎉 The pull request of @user has been merged." / "🎉🎈 @user has been awarded **$300** by **Org**!"
    taken: /pull request of @\S+ has been merged|has been awarded \*\*/,
  },
  {
    name: "opire", login: "opirebot[bot]", combine: "sum",
    // "@user created a $20.00 reward using [Opire](https://opire.dev)" — one comment per reward.
    announce: /created a (\S+) reward using/,
    // "🔥 The user @user has claimed all rewards for this issue."
    claim: /has claimed all rewards for this issue/,
  },
];

/** Rows of Algora's attempt table: "| 🟢 @user | Nov 10, 2025, 07:59:01 AM | #35911 | [Reward](…) |". */
const ATTEMPT_ROW = /^\|[^|@\n]*@[\w-]+\s*\|[^|\n]*\|\s*([^|\n]*?)\s*\|/gm;

const bodiesFrom = (comments: Comment[], f: Funder): string[] =>
  comments.filter((c) => c.user?.type === "Bot" && c.user.login?.toLowerCase() === f.login).map((c) => c.body ?? "");

/** Find the authoritative (funder-posted) reward on an issue, if any. */
export function parseFunderAmount(comments: Comment[]): { amount: Amount; funder: string } | null {
  for (const f of FUNDERS) {
    const amounts: Amount[] = [];
    for (const body of bodiesFrom(comments, f)) {
      const m = f.announce.exec(body);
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

/** Read how contested the bounty is from the funder bot's comments; null when no funder bot commented. */
export function parseBountyStatus(comments: Comment[]): BountyStatus | null {
  for (const f of FUNDERS) {
    const bodies = bodiesFrom(comments, f);
    if (!bodies.length) continue;
    const table = [...bodies].reverse().find((b) => f.announce.test(b)) ?? "";
    const solutions = [...table.matchAll(ATTEMPT_ROW)].map((m) => m[1]);
    const claims = new Set<string>();
    let taken = false;
    for (const body of bodies) {
      const m = f.claim.exec(body);
      if (m) claims.add(m[1] ?? "claimed");
      if (f.taken?.test(body)) taken = true;
    }
    const tablePrs = solutions.filter((s) => /#\d+/.test(s)).length;
    return { attempts: solutions.length, prs: Math.max(tablePrs, claims.size), taken };
  }
  return null;
}
