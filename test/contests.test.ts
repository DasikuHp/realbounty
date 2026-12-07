import { describe, it, expect } from "vitest";
import { parseSherlock, parseCode4rena, parseCantina, fetchContests } from "../src/contests.js";

// First entry of each feed is trimmed from a real response fetched 2026-12-07. The second entries are
// made up (private / non-public / undated) to exercise the filters.
const SHERLOCK = { page: 1, next_page: 2, items: [
  { prize_pool: 1984400, type_label: "Public Bug Bounty", private: false, token: "USDC", id: 1140, starts_at: 1757948400, status: "FINISHED", title: "Ethereum Fusaka Upgrade", ends_at: 1760367600, rewards: 2000000 },
  { prize_pool: 50000, private: true, token: "USDC", id: 9, starts_at: 1757948400, status: "FINISHED", title: "Private one", ends_at: 1760367600 },
] };
const C4 = { data: { audits: [
  { auditType: "Audit", codeAccess: "public", endTime: "2026-05-04T20:00:00.000Z", formattedAmount: "$22,000 in USDC", slug: "2026-04-monetrix", startTime: "2026-04-24T20:00:00.000Z", status: "Completed", title: "Monetrix" },
  { auditType: "Audit", codeAccess: "top_secret", endTime: "2026-05-27T20:00:00.000Z", formattedAmount: "$135,000 in USDC", slug: "2026-04-k2", startTime: "2026-04-27T20:00:00.000Z", status: "Completed", title: "K2" },
] }, pagination: { total: 475 } };
const CANTINA = [
  { id: "e7af4986", name: "eigenlayer-contracts", url: "https://cantina.xyz/competitions/e7af4986-183d-4764-8bd2-1d6b47f87d99", company: { name: "Eigenlayer" }, timeframe: { start: "2025-03-07T18:00:00Z", end: "2025-03-28T20:00:00Z" }, status: "complete", currencyCode: "USDC", totalRewardPot: "2500000", kind: "public_contest" },
  { id: "x", name: null, url: "https://cantina.xyz/competitions/x", status: "complete", currencyCode: "USDC", totalRewardPot: "10000", kind: "private_contest" },
];

describe("contest parsers", () => {
  it("normalises Sherlock contests and drops private ones", () => {
    expect(parseSherlock(SHERLOCK)).toEqual([{
      platform: "sherlock", title: "Ethereum Fusaka Upgrade", url: "https://audits.sherlock.xyz/contests/1140",
      prize: 1984400, currency: "USDC", startsAt: "2025-09-15T15:00:00.000Z", endsAt: "2025-10-13T15:00:00.000Z",
    }]);
  });
  it("normalises Code4rena audits, reads the prize, and drops non-public ones", () => {
    expect(parseCode4rena(C4)).toEqual([{
      platform: "code4rena", title: "Monetrix", url: "https://code4rena.com/audits/2026-04-monetrix",
      prize: 22000, currency: "$", startsAt: "2026-04-24T20:00:00.000Z", endsAt: "2026-05-04T20:00:00.000Z",
    }]);
  });
  it("normalises Cantina competitions and drops private or undated ones", () => {
    expect(parseCantina(CANTINA)).toEqual([{
      platform: "cantina", title: "Eigenlayer: eigenlayer-contracts", url: "https://cantina.xyz/competitions/e7af4986-183d-4764-8bd2-1d6b47f87d99",
      prize: 2500000, currency: "USDC", startsAt: "2025-03-07T18:00:00Z", endsAt: "2025-03-28T20:00:00Z",
    }]);
  });
  it("survives malformed payloads", () => {
    expect(parseSherlock(null)).toEqual([]);
    expect(parseCode4rena({})).toEqual([]);
    expect(parseCantina({ nope: 1 })).toEqual([]);
  });
});

describe("fetchContests", () => {
  const getJson = async (url: string) => {
    if (url.includes("sherlock")) return SHERLOCK;
    if (url.includes("code4rena")) return C4;
    throw new Error("HTTP 429");
  };
  it("shows only contests that have not ended, unless asked for all", async () => {
    const warn: string[] = [];
    const before = Date.parse("2026-05-01T00:00:00Z");
    expect((await fetchContests({ all: false, now: before }, getJson, (m) => warn.push(m))).map((c) => c.title)).toEqual(["Monetrix"]);
    expect((await fetchContests({ all: false, now: Date.parse("2026-12-07T00:00:00Z") }, getJson, () => {})).length).toBe(0);
    expect((await fetchContests({ all: true, now: before }, getJson, () => {})).map((c) => c.platform).sort()).toEqual(["code4rena", "sherlock"]);
  });
  it("warns about a source that fails and keeps the others", async () => {
    const warn: string[] = [];
    const out = await fetchContests({ all: true, now: 0 }, getJson, (m) => warn.push(m));
    expect(out.length).toBe(2);
    expect(warn).toEqual(["cantina contests unavailable (HTTP 429)"]);
  });
});
