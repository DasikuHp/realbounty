import { describe, it, expect } from "vitest";
import { parseAmount } from "../src/score.js";
import { parseFunderAmount, type Comment } from "../src/funder.js";

// Comment bodies below are copied from real bot comments (flydelabs/flyde#112,
// outerbase/starbasedb#59, flowese/UdioWrapper#7, CornelParsch21/client-go#1, Ikalus1988/MisakaNet#6447).
const algora = (body: string): Comment => ({ user: { login: "algora-pbc[bot]", type: "Bot" }, body });
const opire = (body: string): Comment => ({ user: { login: "opirebot[bot]", type: "Bot" }, body });
const ALGORA_ANNOUNCE = "## 💎 $15 bounty [• Flyde](https://algora.io/flydelabs)\n### Steps to solve:\n1. **Start working**: Comment `/attempt #112` with your implementation plan";
const ALGORA_CLAIM = "💡 @someone submitted a [pull request](https://github.com/outerbase/starbasedb/pull/76) that claims the bounty. You can [visit your bounty board](https://console.algora.io/org/outerbase/bounties) to reward.";
const OPIRE_ANNOUNCE = "@sandip22890 created a $20.00 reward using [Opire](https://opire.dev) \n <details><summary>How to earn this reward?</summary>";

describe("parseFunderAmount: only real funder bots count", () => {
  it("reads the Algora bot's bounty announcement", () => {
    expect(parseFunderAmount([algora(ALGORA_ANNOUNCE)])).toMatchObject({ funder: "algora", amount: { value: 15, source: "funder" } });
  });
  it("reads the Opire bot's reward announcement", () => {
    expect(parseFunderAmount([opire(OPIRE_ANNOUNCE)])).toMatchObject({ funder: "opire", amount: { value: 20, source: "funder" } });
  });
  it("rejects a human whose login merely contains a funder name", () => {
    expect(parseFunderAmount([{ user: { login: "bossman", type: "User" }, body: "I offer a bounty of $5000" }])).toBeNull();
    expect(parseFunderAmount([{ user: { login: "algora-fan", type: "User" }, body: ALGORA_ANNOUNCE }])).toBeNull();
    expect(parseFunderAmount([{ user: { login: "opire-rewards", type: "User" }, body: OPIRE_ANNOUNCE }])).toBeNull();
  });
  it("rejects the right login when the account is not a Bot", () => {
    expect(parseFunderAmount([{ user: { login: "algora-pbc[bot]", type: "User" }, body: ALGORA_ANNOUNCE }])).toBeNull();
  });
  it("ignores Algora bot comments that are not a bounty announcement", () => {
    expect(parseFunderAmount([algora(ALGORA_CLAIM)])).toBeNull();
  });
  it("ignores Opire bot refusals that mention an amount", () => {
    expect(parseFunderAmount([opire("😅 Ups... you cannot create a reward of $10.00. It needs to be at least $20.00")])).toBeNull();
    expect(parseFunderAmount([opire("😅 Ups... this issue does not have any reward yet!")])).toBeNull();
  });
  it("sums several Opire rewards on one issue", () => {
    expect(parseFunderAmount([opire(OPIRE_ANNOUNCE), opire("@other created a $30.00 reward using [Opire](https://opire.dev)")])?.amount.value).toBe(50);
  });
  it("uses the latest Algora announcement when the bounty was changed", () => {
    expect(parseFunderAmount([algora(ALGORA_ANNOUNCE), algora("## 💎 $40 bounty [• Flyde](https://algora.io/flydelabs)")])?.amount.value).toBe(40);
  });
});

describe("parseAmount: no amounts out of ordinary prose", () => {
  it("does not read a number followed by a k-word as thousands", () => {
    expect(parseAmount("Support 3 keys per user", "title")).toBeNull();
    expect(parseAmount("$3 keys", "title")?.value).toBe(3);
  });
  it("does not glue separate numbers together", () => {
    expect(parseAmount("$5 2024 roadmap", "title")?.value).toBe(5);
  });
  it("does not treat a bare k-number as money", () => {
    expect(parseAmount("reach 10k users", "title")).toBeNull();
  });
  it("still expands k on a real amount", () => {
    expect(parseAmount("$1.5k", "title")?.value).toBe(1500);
    expect(parseAmount("[$10K bounty]", "title")?.value).toBe(10000);
    expect(parseAmount("2k USDC", "title")).toMatchObject({ value: 2000, currency: "USDC" });
  });
  it("keeps the full currency code", () => {
    expect(parseAmount("$1,250.50 USDC", "title")).toMatchObject({ value: 1250.5, currency: "USDC" });
  });
});

// ---- density rescue, full reputation coverage, alert selection ----
import { beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rankBounties, FARM_DENSITY } from "../src/score.js";
import { applyReputation, type RepoMeta } from "../src/reputation.js";
import { fetchRepoMeta, enrichReputation } from "../src/enrich.js";
import { preselect, finalize } from "../src/select.js";
import type { Bounty, RawIssue } from "../src/types.js";

const YEARS = 365 * 86400000;
const raw = (repo: string, n: number, title = `Fix thing number ${n} properly`): RawIssue => ({
  title, html_url: `https://github.com/${repo}/issues/${n}`, repository_url: `https://api.github.com/repos/${repo}`,
  state: "open", created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  comments: 0, labels: [{ name: "bounty" }], body: "", assignees: [],
});
const distinct = ["Add dark mode", "Crash on empty input", "Support YAML config", "Speed up cold start", "Document the plugin API",
  "Windows path handling", "Retry failed uploads", "Paginate the list view", "Export to CSV", "Keyboard shortcuts",
  "Fix flaky login test", "Upgrade the parser", "Localise error messages", "Validate webhook signatures", "Cache DNS lookups", "Trim log output"];
const dense = (repo: string): RawIssue[] => distinct.slice(0, FARM_DENSITY).map((t, i) => raw(repo, i + 1, t));
const meta = (over: Partial<RepoMeta> = {}): RepoMeta => ({
  full_name: "big/project", stargazers_count: 0, archived: false, fork: false,
  created_at: new Date(Date.now() - 4 * YEARS).toISOString(), pushed_at: new Date().toISOString(), ...over,
});
const bounty = (over: Partial<Bounty> = {}): Bounty => ({
  repo: "a/b", owner: "a", title: "t", url: "u", labels: [], comments: 0, reactions: 0, createdAt: "",
  updatedAt: new Date().toISOString(), assigned: false, amount: null, funder: null, source: "github",
  score: 0, spam: false, reasons: [], ...over,
});

describe("density is a suspicion that reputation can lift", () => {
  it("un-hides an established repo that simply posts many bounties", () => {
    const b = rankBounties(dense("big/project"))[0];
    expect(b.spam).toBe(true);
    applyReputation(b, meta({ stargazers_count: 5000 }));
    expect(b.spam).toBe(false);
    expect(b.score).toBeGreaterThan(0);
    expect(b.reasons.some((r) => r.startsWith("farm:"))).toBe(false);
  });
  it("keeps a low-star dense repo hidden", () => {
    const b = rankBounties(dense("big/project"))[0];
    applyReputation(b, meta({ stargazers_count: 20 }));
    expect(b.spam).toBe(true);
  });
  it("keeps a young dense repo hidden even with stars", () => {
    const b = rankBounties(dense("big/project"))[0];
    applyReputation(b, meta({ stargazers_count: 5000, created_at: new Date(Date.now() - 30 * 86400000).toISOString() }));
    expect(b.spam).toBe(true);
  });
  it("never rescues a farm-shaped title, whatever the stars", () => {
    const issues = dense("big/project");
    issues[0].title = "[wildcard] anything";
    const b = rankBounties(issues).find((x) => x.title.startsWith("[wildcard]"))!;
    applyReputation(b, meta({ stargazers_count: 50000 }));
    expect(b.spam).toBe(true);
  });
});

describe("reputation covers every candidate", () => {
  beforeEach(() => { process.env.REALBOUNTY_CACHE = mkdtempSync(join(tmpdir(), "rb-")); });
  const fakeGql = (stars: number, missing = new Set<string>()) => {
    const calls: string[] = [];
    const gql = async (query: string) => {
      calls.push(query);
      const data: Record<string, unknown> = {};
      for (const m of query.matchAll(/(r\d+):repository\(owner:"([^"]+)",name:"([^"]+)"\)/g)) {
        const full = `${m[2]}/${m[3]}`;
        data[m[1]] = missing.has(full) ? null : { nameWithOwner: full, stargazerCount: stars, isArchived: false, isFork: false, createdAt: "2019-01-01T00:00:00Z", pushedAt: "2026-12-01T00:00:00Z" };
      }
      return { data };
    };
    return { gql, calls };
  };
  it("batches 50 repos per request and maps aliases back to repos", async () => {
    const repos = Array.from({ length: 120 }, (_, i) => `org${i}/repo${i}`);
    const { gql, calls } = fakeGql(777);
    const out = await fetchRepoMeta(repos, gql);
    expect(calls.length).toBe(3);
    expect(out.size).toBe(120);
    expect(out.get("org119/repo119")?.stargazers_count).toBe(777);
  });
  it("skips repos GitHub cannot resolve and serves repeats from cache", async () => {
    const { gql, calls } = fakeGql(5, new Set(["gone/repo"]));
    const first = await fetchRepoMeta(["ok/repo", "gone/repo"], gql);
    expect(first.has("ok/repo")).toBe(true);
    expect(first.has("gone/repo")).toBe(false);
    await fetchRepoMeta(["ok/repo"], gql);
    expect(calls.length).toBe(1);
  });
  it("looks up every non-spam repo and every density suspect, not just the top few", async () => {
    const issues = [...Array.from({ length: 70 }, (_, i) => raw(`solo${i}/repo`, 1, distinct[i % distinct.length] + " " + "x".repeat(i))), ...dense("big/project")];
    const { gql } = fakeGql(4000);
    const ranked = await enrichReputation(rankBounties(issues), gql);
    expect(ranked.every((b) => b.stars === 4000)).toBe(true);
    expect(ranked.filter((b) => b.repo === "big/project").every((b) => !b.spam)).toBe(true);
  });
});

describe("alert selection", () => {
  const rows = [1, 2, 3, 4, 5].map((n) => bounty({ url: `u${n}`, stars: n * 100, score: 10 - n, amount: { value: n * 100, currency: "$", raw: `$${n * 100}`, source: "title" } }));
  const flags = { all: false, onlyNew: true, minStars: 0, min: 0, sort: "score" as const, limit: 2 };
  it("drops spam, already-seen rows and low-star repos before the amount is verified", () => {
    const pool = preselect([...rows, bounty({ url: "s", spam: true })], { ...flags, minStars: 200 }, new Set(["u5"]));
    expect(pool.map((b) => b.url)).toEqual(["u2", "u3", "u4"]);
  });
  it("keeps spam when --all is set", () => {
    expect(preselect([bounty({ url: "s", spam: true })], { ...flags, all: true, onlyNew: false }, new Set()).length).toBe(1);
  });
  it("applies --min, --sort and --limit last", () => {
    expect(finalize(rows, { ...flags, min: 200, sort: "value", limit: 2 }).map((b) => b.url)).toEqual(["u5", "u4"]);
  });
  it("only what was shown counts as seen, so a capped run loses nothing", () => {
    const seen = new Set<string>();
    const run = () => { const shown = finalize(preselect(rows, flags, seen), flags); for (const b of shown) seen.add(b.url); return shown.map((b) => b.url); };
    expect(run()).toEqual(["u1", "u2"]);
    expect(run()).toEqual(["u3", "u4"]);
    expect(run()).toEqual(["u5"]);
    expect(run()).toEqual([]);
  });
});

describe("density rescue is conservative", () => {
  it("keeps a real farm's numbers hidden (Ikalus1988/MisakaNet on 2026-12-07: 569 stars, 222 days old)", () => {
    const b = rankBounties(dense("big/project"))[0];
    applyReputation(b, meta({ stargazers_count: 569, created_at: new Date(Date.now() - 222 * 86400000).toISOString() }));
    expect(b.spam).toBe(true);
  });
  it("does not rescue on stars alone or on age alone", () => {
    const young = rankBounties(dense("big/project"))[0];
    applyReputation(young, meta({ stargazers_count: 50000, created_at: new Date(Date.now() - 300 * 86400000).toISOString() }));
    expect(young.spam).toBe(true);
    const small = rankBounties(dense("big/project"))[0];
    applyReputation(small, meta({ stargazers_count: 900 }));
    expect(small.spam).toBe(true);
  });
});

import { resolveMinStars, DEFAULT_MIN_STARS } from "../src/select.js";

describe("default star filter", () => {
  it("hides repos under the default floor once stars are known", () => {
    expect(DEFAULT_MIN_STARS).toBe(50);
    expect(resolveMinStars(undefined, true)).toBe(50);
  });
  it("is off without authentication, where no stars are known", () => {
    expect(resolveMinStars(undefined, false)).toBe(0);
  });
  it("always yields to an explicit --min-stars, including 0", () => {
    expect(resolveMinStars(0, true)).toBe(0);
    expect(resolveMinStars(500, true)).toBe(500);
    expect(resolveMinStars(500, false)).toBe(500);
  });
});
