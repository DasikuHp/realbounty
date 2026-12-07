import { describe, it, expect } from "vitest";
import {
  parseAmount, skeleton, repoFarmCounts, templateFarms, scoreIssue, rankBounties, FARM_DENSITY,
} from "../src/score.js";
import { parseFunderAmount } from "../src/funder.js";
import type { RawIssue } from "../src/types.js";

const issue = (o: { repo: string; title: string; num?: number; comments?: number; reactions?: { total_count?: number }; labels?: { name: string }[]; body?: string; assignees?: unknown[]; updated_at?: string }): RawIssue => ({
  title: o.title,
  html_url: `https://github.com/${o.repo}/issues/${o.num ?? 1}`,
  repository_url: `https://api.github.com/repos/${o.repo}`,
  state: "open",
  created_at: new Date().toISOString(),
  updated_at: o.updated_at ?? new Date().toISOString(),
  comments: o.comments ?? 0,
  reactions: o.reactions,
  labels: o.labels ?? [{ name: "\u{1F48E} Bounty" }],
  body: o.body ?? "",
  assignees: o.assignees ?? [],
});

describe("parseAmount", () => {
  it("does not truncate multi-digit amounts without separators", () => {
    expect(parseAmount("[$2340]", "title")?.value).toBe(2340);
  });
  it("handles thousands separators and decimals", () => {
    expect(parseAmount("$1,250.50 USDC", "title")?.value).toBe(1250.5);
  });
  it("expands k suffix", () => {
    expect(parseAmount("reward: $8k", "title")?.value).toBe(8000);
  });
  it("reads euro and pound symbols", () => {
    expect(parseAmount("€2.00", "title")).toMatchObject({ value: 2, currency: "EUR" });
    expect(parseAmount("£500", "title")).toMatchObject({ value: 500, currency: "GBP" });
  });
  it("returns null when there is no amount", () => {
    expect(parseAmount("Add dark mode", "title")).toBeNull();
  });
  it("ignores a bare number with no currency", () => {
    expect(parseAmount("fixes issue 1234 in parser", "title")).toBeNull();
  });
  it("records the source", () => {
    expect(parseAmount("$10", "funder")?.source).toBe("funder");
  });
});

describe("skeleton and templateFarms", () => {
  it("collapses titles that differ only in number/filename", () => {
    expect(skeleton("[ Bounty $8k ] [ API ] Fix main.py has no CORS"))
      .toBe(skeleton("[ Bounty $7k ] [ API ] Fix ratelimit.py has no CORS"));
  });
  it("keeps genuinely different titles apart", () => {
    expect(skeleton("Fix main.py has no CORS"))
      .not.toBe(skeleton("Fix main.py leaks the token"));
  });
  it("detects a repo with >=5 near-identical titles (filename/number vary)", () => {
    const files = ["a.py", "b.py", "c.py", "d.py", "e.py"];
    const items = files.map((f, i) =>
      issue({ repo: "farm/x", num: i, title: `[ Bounty $${i + 1}k ] [ API ] Fix ${f} has no CORS` }));
    const farms = templateFarms(items);
    expect(farms.has("farm/x")).toBe(true);
    expect(farms.size).toBe(1);
  });
  it("applies a soft score penalty (not a hard spam flag) to template clusters", () => {
    const counts = repoFarmCounts([]);
    const tmpl = new Set(["farm/x"]);
    const b = scoreIssue(issue({ repo: "farm/x", title: "Fix a.py has no CORS", comments: 1 }), counts, tmpl);
    const clean = scoreIssue(issue({ repo: "ok/y", title: "Fix a.py has no CORS", comments: 1 }), counts, new Set());
    expect(b.spam).toBe(false);
    expect(b.score).toBeLessThan(clean.score);
  });
  it("does not flag distinct real titles", () => {
    const farms = templateFarms([
      issue({ repo: "real/y", num: 1, title: "Add Vue integration" }),
      issue({ repo: "real/y", num: 2, title: "Broken imports after moving files" }),
      issue({ repo: "real/y", num: 3, title: "Support PHP SDK" }),
    ]);
    expect(farms.has("real/y")).toBe(false);
  });
});

describe("scoreIssue spam detection", () => {
  const counts = repoFarmCounts([]);
  const noFarms = new Set<string>();
  it("flags density farms", () => {
    const c = new Map([["farm/z", FARM_DENSITY]]);
    expect(scoreIssue(issue({ repo: "farm/z", title: "whatever" }), c, noFarms).spam).toBe(true);
  });
  it("flags wildcard and answer-question farm titles", () => {
    expect(scoreIssue(issue({ repo: "a/b", title: "[wildcard] do a thing" }), counts, noFarms).spam).toBe(true);
    expect(scoreIssue(issue({ repo: "a/b", title: "`task phrase` — answer 2 linked question(s)" }), counts, noFarms).spam).toBe(true);
  });
  it("keeps a real issue with engagement", () => {
    const b = scoreIssue(issue({ repo: "go-gitea/gitea", title: "Add inline comments on commits", reactions: { total_count: 9 }, comments: 4 }), counts, noFarms);
    expect(b.spam).toBe(false);
    expect(b.score).toBeGreaterThan(0);
  });
  it("penalises assigned issues", () => {
    const open = scoreIssue(issue({ repo: "a/b", title: "x", comments: 2 }), counts, noFarms).score;
    const taken = scoreIssue(issue({ repo: "a/b", title: "x", comments: 2, assignees: [{}] }), counts, noFarms).score;
    expect(taken).toBeLessThan(open);
  });
  it("does not reward a self-declared title amount as legitimacy", () => {
    const withAmt = scoreIssue(issue({ repo: "a/b", title: "Fix bug [$8k]" }), counts, noFarms);
    const without = scoreIssue(issue({ repo: "a/b", title: "Fix bug" }), counts, noFarms);
    expect(withAmt.score).toBe(without.score);
  });
});

describe("rankBounties", () => {
  it("puts non-spam before spam", () => {
    const raw = [
      ...Array.from({ length: FARM_DENSITY }, (_, i) => issue({ repo: "farm/f", num: i, title: `[wildcard] ${i}` })),
      issue({ repo: "real/a", title: "Nice feature", comments: 3 }),
    ];
    const r = rankBounties(raw);
    expect(r[0].spam).toBe(false);
    expect(r[r.length - 1].spam).toBe(true);
  });
});

describe("parseFunderAmount", () => {
  it("reads an Algora bot bounty comment", () => {
    const r = parseFunderAmount([
      { user: { login: "someone" }, body: "I'll take this" },
      { user: { login: "algora-pbc[bot]", type: "Bot" }, body: "## \u{1F48E} $500 bounty\nSteps to solve..." },
    ]);
    expect(r).toMatchObject({ funder: "algora" });
    expect(r?.amount.value).toBe(500);
    expect(r?.amount.source).toBe("funder");
  });
  it("ignores a non-funder comment that mentions money", () => {
    expect(parseFunderAmount([{ user: { login: "randomdev" }, body: "this is worth $1000 imo" }])).toBeNull();
  });
});
