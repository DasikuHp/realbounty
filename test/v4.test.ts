import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBountyStatus, parseFunderAmount, type Comment } from "../src/funder.js";
import { fetchCommentsBatch, enrichWithFunder } from "../src/github.js";
import { fetchPayouts, enrichPayouts } from "../src/payouts.js";
import { cmpBounty } from "../src/score.js";
import { finalize } from "../src/select.js";
import type { Bounty } from "../src/types.js";

// Bot comment bodies are copied from go-gitea/gitea#35898, go-gitea/gitea#4898, coollabsio/coolify#6894
// and flowese/UdioWrapper#7 (2026-12-07), shortened where marked with "…".
const algora = (body: string): Comment => ({ user: { login: "algora-pbc[bot]", type: "Bot" }, body });
const opire = (body: string): Comment => ({ user: { login: "opirebot[bot]", type: "Bot" }, body });
const ANNOUNCE = "## 💎 $300 bounty [• Gitea](https://algora.io/go-gitea)\n\n### Steps to solve:\n1. **Start working**: Comment `/attempt #35898` with your implementation plan\n…";
const ANNOUNCE_WITH_ATTEMPTS = ANNOUNCE + "\n\nThank you for contributing to go-gitea/gitea!\n\n| Attempt | Started (UTC) | Solution | Actions |\n| --- | --- | --- | --- |\n| 🟢 @brymut | Nov 10, 2025, 07:59:01 AM | #35911 | [Reward](https://algora.io/claims/XPTA4aAmgEniv51F) |\n| 🟢 @Bot-GJ16 | Nov 10, 2025, 08:05:32 AM | #35914 | [Reward](https://algora.io/claims/7VQBeqaQNcoiCsJn) |\n| 🟢 @melmathari | Nov 24, 2025, 02:44:37 PM | WIP |  |";
const CLAIM = "💡 @RedCocoon submitted a [pull request](https://github.com/go-gitea/gitea/pull/32384) that claims the bounty. You can [visit your bounty board](https://console.algora.io/org/go-gitea/bounties) to reward.";
const MERGED = "🎉 The pull request of @brymut has been merged. The bounty can be rewarded [here](https://algora.io/claims/XPTA4aAmgEniv51F) cc @lunny";
const AWARDED = "🎉🎈 @brymut has been awarded **$300** by **Gitea**! 🎈🎊";

const bounty = (over: Partial<Bounty> = {}): Bounty => ({
  repo: "a/b", owner: "a", title: "t", url: "https://github.com/a/b/issues/1", labels: [], comments: 0, reactions: 0,
  createdAt: "", updatedAt: new Date().toISOString(), assigned: false, amount: null, funder: null, source: "github",
  score: 0, spam: false, reasons: [], ...over,
});

describe("parseBountyStatus: is the bounty still winnable?", () => {
  it("reports a fresh bounty as untouched", () => {
    expect(parseBountyStatus([algora(ANNOUNCE)])).toEqual({ attempts: 0, prs: 0, taken: false });
  });
  it("counts attempts and submitted PRs from the bot's attempt table", () => {
    expect(parseBountyStatus([algora(ANNOUNCE_WITH_ATTEMPTS)])).toEqual({ attempts: 3, prs: 2, taken: false });
  });
  it("counts a PR that claims the bounty even without a table row", () => {
    expect(parseBountyStatus([algora(ANNOUNCE), algora(CLAIM)])).toEqual({ attempts: 0, prs: 1, taken: false });
    expect(parseBountyStatus([algora(ANNOUNCE), algora(CLAIM), algora(CLAIM)])?.prs).toBe(1); // same PR twice
  });
  it("marks a merged or awarded bounty as taken", () => {
    expect(parseBountyStatus([algora(ANNOUNCE_WITH_ATTEMPTS), algora(MERGED)])?.taken).toBe(true);
    expect(parseBountyStatus([algora(ANNOUNCE), algora(AWARDED)])?.taken).toBe(true);
  });
  it("reads an Opire reward that has been claimed", () => {
    const claimed = "🔥 The user @TintinSDev has claimed all rewards for this issue.\n🎯 You can see the PR [here](https://github.com/flowese/UdioWrapper/pull/14)";
    expect(parseBountyStatus([opire("@sandip22890 created a $20.00 reward using [Opire](https://opire.dev)"), opire(claimed)])).toEqual({ attempts: 0, prs: 1, taken: false });
  });
  it("reads Algora's 2023 announcement format (golang-cafe/job-board#108)", () => {
    const old = [algora("💎 **$50.00** bounty created by dm161"),
      algora("💡 **mahmoudfarouq** submitted a [pull request](https://github.com/golang-cafe/job-board/pull/123) that claims the bounty. You can [visit your org dashboard](https://console.algora.io) to reward.")];
    expect(parseFunderAmount(old)).toMatchObject({ funder: "algora", amount: { value: 50, source: "funder" } });
    expect(parseBountyStatus(old)).toEqual({ attempts: 0, prs: 1, taken: false });
    // job-board#74: the same announcement, indented.
    expect(parseFunderAmount([algora("  💎 **$50.00** bounty created by dm161")])?.amount.value).toBe(50);
  });
  it("knows nothing when no funder bot spoke, and ignores humans imitating the bot", () => {
    expect(parseBountyStatus([{ user: { login: "someone", type: "User" }, body: "I'll take it" }])).toBeNull();
    expect(parseBountyStatus([{ user: { login: "algora-fan", type: "User" }, body: AWARDED }])).toBeNull();
  });
});

/** Fake GraphQL endpoint for the batched comment query; `byIssue` maps "owner/name#n" to comment nodes. */
const commentGql = (byIssue: Record<string, { id: string; login: string; type: string; body: string }[]>) => {
  const calls: string[] = [];
  const gql = async (query: string) => {
    calls.push(query);
    const data: Record<string, unknown> = {};
    for (const m of query.matchAll(/(i\d+):repository\(owner:"([^"]+)",name:"([^"]+)"\)\{issue\(number:(\d+)\)/g)) {
      const nodes = (byIssue[`${m[2]}/${m[3]}#${m[4]}`] ?? []).map((c) => ({ id: c.id, author: { login: c.login, __typename: c.type }, body: c.body }));
      data[m[1]] = { issue: { head: { nodes }, tail: { nodes: nodes.slice(-2) } } };
    }
    return { data };
  };
  return { gql, calls };
};

describe("fetchCommentsBatch", () => {
  it("reads many issues per request and restores the REST-style bot login", async () => {
    const { gql, calls } = commentGql({ "a/b#1": [{ id: "c1", login: "algora-pbc", type: "Bot", body: ANNOUNCE }, { id: "c2", login: "dev", type: "User", body: "hi" }] });
    const issues = Array.from({ length: 31 }, (_, i) => ({ repo: "a/b", number: i + 1 }));
    const out = await fetchCommentsBatch(issues, gql);
    expect(calls.length).toBe(3); // 15 issues per request
    expect(out.get("a/b#1")).toEqual([{ user: { login: "algora-pbc[bot]", type: "Bot" }, body: ANNOUNCE }, { user: { login: "dev", type: "User" }, body: "hi" }]);
    expect(out.get("a/b#2")).toEqual([]);
  });
  it("skips a batch that fails and says so, instead of failing the run", async () => {
    const warn: string[] = [];
    const out = await fetchCommentsBatch([{ repo: "a/b", number: 1 }], async () => { throw new Error("boom"); }, (m) => warn.push(m));
    expect(out.size).toBe(0);
    expect(warn[0]).toContain("boom");
  });
});

describe("enrichWithFunder", () => {
  const node = (id: string, body: string) => ({ id, login: "algora-pbc", type: "Bot", body });
  it("verifies every candidate, not only the first few, and records competition", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => bounty({ url: `https://github.com/a/b/issues/${i + 1}` }));
    const { gql } = commentGql({
      "a/b#60": [node("x1", ANNOUNCE)],
      "a/b#59": [node("y1", ANNOUNCE_WITH_ATTEMPTS)],
      "a/b#58": [node("z1", ANNOUNCE), node("z2", AWARDED)],
    });
    const out = await enrichWithFunder(rows, gql);
    const by = (n: number) => out.find((b) => b.url.endsWith(`/${n}`))!;
    expect(by(60)).toMatchObject({ funder: "algora", amount: { value: 300, source: "funder" }, attempts: 0, prs: 0, taken: false });
    expect(by(59)).toMatchObject({ attempts: 3, prs: 2, taken: false });
    expect(by(58).taken).toBe(true);
    expect(by(60).score).toBeGreaterThan(by(59).score); // an untouched bounty beats a contested one
    expect(by(1).funder).toBeNull();
  });
  it("does not spend requests on rows already known to be spam", async () => {
    const { gql, calls } = commentGql({});
    await enrichWithFunder([bounty({ spam: true })], gql);
    expect(calls.length).toBe(0);
  });
});

describe("payout history", () => {
  beforeEach(() => { process.env.REALBOUNTY_CACHE = mkdtempSync(join(tmpdir(), "rb-")); });
  const payoutGql = (counts: Record<string, number>) => {
    const calls: string[] = [];
    const gql = async (query: string) => {
      calls.push(query);
      const data: Record<string, unknown> = {};
      for (const m of query.matchAll(/(p\d+):search\([^)]*query:"repo:(\S+) /g)) data[m[1]] = { issueCount: counts[m[2]] ?? 0 };
      return { data };
    };
    return { gql, calls };
  };
  it("counts awarded bounties per repo in one request and caches zeros too", async () => {
    const { gql, calls } = payoutGql({ "highlight/highlight": 29 });
    const out = await fetchPayouts(["highlight/highlight", "nobody/pays"], gql);
    expect(out.get("highlight/highlight")).toBe(29);
    expect(out.get("nobody/pays")).toBe(0);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain('commenter:app/algora-pbc \\"has been awarded\\" in:comments');
    await fetchPayouts(["highlight/highlight", "nobody/pays"], gql);
    expect(calls.length).toBe(1);
  });
  it("rewards proven payers and marks funders that never paid", async () => {
    const { gql } = payoutGql({ "good/repo": 12 });
    const verified = { value: 100, currency: "$", raw: "$100", source: "funder" as const };
    const good = bounty({ repo: "good/repo", funder: "algora", amount: verified });
    const bad = bounty({ repo: "bad/repo", funder: "algora", amount: verified });
    const unverified = bounty({ repo: "other/repo" });
    await enrichPayouts([good, bad, unverified], gql);
    expect(good.paid).toBe(12);
    expect(bad.paid).toBe(0);
    expect(unverified.paid).toBeUndefined();
    expect(good.score).toBeGreaterThan(0);
    expect(bad.score).toBeLessThan(0);
  });
});

describe("ranking by trust", () => {
  const verified = (value: number) => ({ value, currency: "$", raw: `$${value}`, source: "funder" as const });
  it("puts a proven payer above a bigger announced amount from a repo that never paid, and both above title claims", () => {
    const proven = bounty({ url: "proven", amount: verified(100), paid: 5, score: 1 });
    const unproven = bounty({ url: "unproven", amount: verified(10000), paid: 0, score: 50 });
    const claim = bounty({ url: "claim", amount: { value: 99999, currency: "$", raw: "$99999", source: "title" }, score: 90 });
    const spam = bounty({ url: "spam", amount: verified(5), paid: 9, spam: true, score: 999 });
    expect([spam, claim, unproven, proven].sort(cmpBounty).map((b) => b.url)).toEqual(["proven", "unproven", "claim", "spam"]);
  });
  it("orders by score within the same trust level", () => {
    const a = bounty({ url: "a", amount: verified(50), paid: 2, score: 10 });
    const b = bounty({ url: "b", amount: verified(900), paid: 2, score: 30 });
    expect([a, b].sort(cmpBounty).map((x) => x.url)).toEqual(["b", "a"]);
  });
});

describe("finalize hides bounties that are already taken", () => {
  const flags = { all: false, min: 0, sort: "score" as const, limit: 10 };
  const rows = [bounty({ url: "open" }), bounty({ url: "gone", taken: true })];
  it("by default", () => { expect(finalize(rows, flags).map((b) => b.url)).toEqual(["open"]); });
  it("but not with --all", () => { expect(finalize(rows, { ...flags, all: true }).length).toBe(2); });
});
