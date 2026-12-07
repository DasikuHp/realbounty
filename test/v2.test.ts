import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyReputation, type RepoMeta } from "../src/reputation.js";
import { buildQueries, searchBounties, FUNDER_COMMENTERS } from "../src/github.js";
import { splitNew } from "../src/watch.js";
import { cacheGet, cacheSet } from "../src/cache.js";
import type { Bounty } from "../src/types.js";

const bounty = (over: Partial<Bounty> = {}): Bounty => ({
  repo: "a/b", owner: "a", title: "t", url: "https://github.com/a/b/issues/1", labels: [],
  comments: 0, reactions: 0, createdAt: "", updatedAt: new Date().toISOString(), assigned: false,
  amount: null, funder: null, source: "github", score: 0, spam: false, reasons: [], ...over,
});
const meta = (over: Partial<RepoMeta> = {}): RepoMeta => ({
  full_name: "a/b", stargazers_count: 0, archived: false, fork: false,
  created_at: new Date(Date.now() - 4 * 365 * 86400000).toISOString(),
  pushed_at: new Date().toISOString(), ...over,
});

describe("applyReputation", () => {
  it("boosts well-starred repos", () => {
    const b = bounty(); applyReputation(b, meta({ stargazers_count: 5000 }));
    expect(b.spam).toBe(false); expect(b.stars).toBe(5000); expect(b.score).toBeGreaterThanOrEqual(20);
  });
  it("flags archived repos as spam", () => {
    const b = bounty(); applyReputation(b, meta({ archived: true, stargazers_count: 9000 }));
    expect(b.spam).toBe(true);
  });
  it("flags brand-new, starless repos as farms", () => {
    const b = bounty();
    applyReputation(b, meta({ stargazers_count: 10, created_at: new Date(Date.now() - 20 * 86400000).toISOString() }));
    expect(b.spam).toBe(true);
    expect(b.reasons.some((r) => r.includes("farm"))).toBe(true);
  });
  it("does not flag an old low-star repo as a farm", () => {
    const b = bounty();
    applyReputation(b, meta({ stargazers_count: 40, created_at: new Date(Date.now() - 5 * 365 * 86400000).toISOString() }));
    expect(b.spam).toBe(false);
  });
  it("is a no-op without metadata", () => {
    const b = bounty(); applyReputation(b, undefined);
    expect(b.stars).toBeUndefined(); expect(b.spam).toBe(false);
  });
});

describe("buildQueries", () => {
  it("includes a query per label and per funder bot", () => {
    const qs = buildQueries(["💎 Bounty", "bounty"], "language:Rust", 5);
    expect(qs.some((x) => x.q.includes('label:"💎 Bounty"') && x.q.includes("language:Rust") && x.pages === 1)).toBe(true);
    for (const h of FUNDER_COMMENTERS) expect(qs.some((x) => x.q.includes(`commenter:${h}`) && x.pages === 5)).toBe(true);
    expect(qs.every((x) => x.q.includes("is:issue") && x.q.includes("is:open"))).toBe(true);
    expect(qs.some((x) => x.q.includes("involves:"))).toBe(false);
  });
});

describe("searchBounties", () => {
  const item = (n: number) => ({ html_url: `https://github.com/o/r/issues/${n}` });
  it("pages through funder-bot results but reads one page per label, de-duplicating by url", async () => {
    const calls: { q: string; page: string }[] = [];
    const get = async (_path: string, p: Record<string, string>) => {
      calls.push({ q: p.q, page: p.page });
      if (!p.q.startsWith("commenter:app/algora-pbc")) return { items: [item(1)] };
      const page = +p.page;                       // 100 + 100 + 30 results
      const size = page < 3 ? 100 : 30;
      return { items: Array.from({ length: size }, (_, i) => item(1000 * page + i)) };
    };
    const out = await searchBounties({ labels: ["bounty"], perLabel: 100, funderPages: 5 }, get);
    expect(calls.filter((c) => c.q.startsWith("commenter:app/algora-pbc")).map((c) => c.page)).toEqual(["1", "2", "3"]);
    expect(calls.filter((c) => c.q.startsWith("label:")).length).toBe(1);
    expect(out.length).toBe(231);                // 230 funder results + issue 1 once
  });
  it("reads a single funder page by default", async () => {
    const calls: string[] = [];
    const get = async (_p: string, p: Record<string, string>) => { calls.push(p.q); return { items: Array.from({ length: 100 }, (_, i) => item(i)) }; };
    await searchBounties({ labels: ["bounty"], perLabel: 100 }, get);
    expect(calls.length).toBe(1 + FUNDER_COMMENTERS.length);
  });
});

describe("splitNew", () => {
  it("separates unseen from seen by url", () => {
    const a = bounty({ url: "u1" }), b = bounty({ url: "u2" });
    const { fresh, known } = splitNew([a, b], new Set(["u2"]));
    expect(fresh.map((x) => x.url)).toEqual(["u1"]);
    expect(known.map((x) => x.url)).toEqual(["u2"]);
  });
});

describe("cache", () => {
  beforeEach(() => { process.env.REALBOUNTY_CACHE = mkdtempSync(join(tmpdir(), "rb-")); });
  it("round-trips a value within its TTL", () => {
    cacheSet("k", { n: 1 });
    expect(cacheGet<{ n: number }>("k", 10_000)).toEqual({ n: 1 });
  });
  it("misses when the TTL has elapsed", () => {
    cacheSet("k", { n: 1 });
    expect(cacheGet("k", -1)).toBeNull();
  });
  it("misses on an unknown key", () => {
    expect(cacheGet("nope", 10_000)).toBeNull();
  });
});
