#!/usr/bin/env node
import { searchBounties, enrichWithFunder, ghAvailable, getter, gqlClient, DEFAULT_LABELS } from "./github.js";
import { enrichReputation } from "./enrich.js";
import { enrichPayouts } from "./payouts.js";
import { remember, loadSeen, splitNew } from "./watch.js";
import { preselect, finalize, resolveMinStars } from "./select.js";
import { rankBounties } from "./score.js";
import { fetchContests, type Contest } from "./contests.js";
import { notify } from "./notify.js";
import type { Bounty } from "./types.js";

interface Flags {
  json: boolean; all: boolean; limit: number; min: number; minStars?: number;
  labels?: string[]; lang?: string; token?: string; help: boolean; gh: boolean;
  sort: "score" | "value" | "stars" | "fresh"; onlyNew: boolean;
  contests: boolean; notify?: string;
}

function parse(argv: string[]): Flags {
  const f: Flags = { json: false, all: false, limit: 25, min: 0, help: false, gh: false, sort: "score", onlyNew: false, contests: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") f.json = true;
    else if (a === "--all") f.all = true;
    else if (a === "--gh") f.gh = true;
    else if (a === "--new") f.onlyNew = true;
    else if (a === "--contests") f.contests = true;
    else if (a === "--notify") f.notify = argv[++i];
    else if (a === "-h" || a === "--help") f.help = true;
    else if (a === "--limit") f.limit = parseInt(argv[++i], 10) || 25;
    else if (a === "--min") f.min = parseFloat(argv[++i]) || 0;
    else if (a === "--min-stars") f.minStars = parseInt(argv[++i], 10) || 0;
    else if (a === "--label") (f.labels ??= []).push(argv[++i]);
    else if (a === "--lang") f.lang = argv[++i];
    else if (a === "--token") f.token = argv[++i];
    else if (a === "--sort") { const v = argv[++i]; if (v === "value" || v === "stars" || v === "fresh" || v === "score") f.sort = v; }
  }
  return f;
}

const HELP = `realbounty — find genuinely funded OSS bounties, minus the AI-farm spam

Usage: realbounty [options]

  --lang <name>    restrict to a language (e.g. TypeScript, Rust, Python)
  --min <n>        only show bounties with a parsed amount >= n
  --min-stars <n>  only show bounties whose repo has >= n stars (default 50 when
                   authenticated; --min-stars 0 shows every repo)
  --sort <k>       score (default) | value | stars | fresh
  --new            show only rows not shown on a previous run (for cron/alerts)
  --notify <url>   also POST the shown rows to a Slack, Discord or generic JSON webhook
                   (or set REALBOUNTY_WEBHOOK); nothing is sent when there are no rows
  --contests       list open audit contests (Sherlock, Code4rena, Cantina) instead of
                   bounties; honours --min, --sort fresh, --new, --all (adds ended), --json
  --label <l>      bounty label to search (repeatable; default: ${DEFAULT_LABELS.join(", ")})
  --gh             use the gh CLI for auth/transport (auto when no token)
  --all            include everything hidden by default: spam/farm issues, bounties
                   already awarded, and repos under the star floor
  --limit <n>      max rows to print (default 25)
  --json           machine-readable output
  --token <t>      GitHub token (or set GITHUB_TOKEN; raises rate limits and
                   lets the tool read reward amounts from issue comments)
  -h, --help

Exit code is 0 on success, 1 on error.`;

function fmtMoney(value: number, currency: string): string {
  const v = value >= 1e6 ? `${(value / 1e6).toFixed(value % 1e6 ? 1 : 0)}M` : value >= 1000 ? `${(value / 1000).toFixed(value % 1000 ? 1 : 0)}k` : `${value}`;
  return `${currency || "?"}${v}`.replace("$$", "$");
}

/** The reward; a trailing "?" marks an amount that is only claimed in the issue, not announced by a funder bot. */
function fmtAmount(b: Bounty): string {
  if (!b.amount) return "—";
  return fmtMoney(b.amount.value, b.amount.currency) + (b.amount.source === "funder" ? "" : "?");
}

function fmtStars(b: Bounty): string {
  if (b.stars === undefined) return "·";
  return b.stars >= 1000 ? `${(b.stars / 1000).toFixed(1)}k` : String(b.stars);
}

function renderTable(head: string[], data: string[][]): string {
  const widths = head.map((h, i) => Math.max(h.length, ...data.map((r) => r[i].length)));
  const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i])).join("  ");
  return [line(head), widths.map((w) => "-".repeat(w)).join("  "), ...data.map(line)].join("\n");
}

/** How many bounties the funder has paid out in this repo; "·" when that is not known. */
function fmtPaid(b: Bounty): string {
  return b.paid === undefined ? "·" : `${b.paid}×`;
}

/** Whether the bounty can still be won, per the funder bot; "·" when no funder bot spoke. */
function fmtStatus(b: Bounty): string {
  if (b.taken) return "awarded";
  if (b.prs) return `${b.prs} PR${b.prs > 1 ? "s" : ""}`;
  if (b.attempts) return `${b.attempts} trying`;
  return b.funder ? "free" : "·";
}

function table(rows: Bounty[]): string {
  return renderTable(["AMOUNT", "PAID", "STATUS", "STARS", "REPO", "TITLE", "URL"],
    rows.map((b) => [fmtAmount(b), fmtPaid(b), fmtStatus(b), fmtStars(b), b.repo, b.title.slice(0, 40), b.url]));
}

async function main() {
  const f = parse(process.argv.slice(2));
  if (f.help) { console.log(HELP); return; }
  if (f.contests) return contestsMain(f);
  const token = f.token ?? process.env.GITHUB_TOKEN;
  const useGh = f.gh || (!token && (await ghAvailable()));
  const get = getter({ useGh, token });
  // Anonymous search allows 10 requests/min, so only page through funder results when authenticated.
  const search = { labels: f.labels, extraQuery: f.lang ? `language:${f.lang}` : undefined, perLabel: 100, funderPages: token || useGh ? 5 : 1 };
  const raw = await searchBounties(search, get);
  let ranked = rankBounties(raw);
  const authed = !!token || useGh;
  if (authed && !f.json) process.stderr.write("reading repo reputation and funder comments...\n");
  // Reputation first, for every candidate: it decides what is a farm before anything is shown or remembered.
  const gql = gqlClient({ useGh, token });
  if (authed) ranked = await enrichReputation(ranked, gql);
  const spamCount = ranked.filter((b) => b.spam).length;
  const minStars = resolveMinStars(f.minStars, authed && !f.all); // --all shows everything that is hidden by default
  const lowStar = minStars > 0 ? ranked.filter((b) => !b.spam && (b.stars ?? 0) < minStars).length : 0;
  let pool = preselect(ranked, { ...f, minStars }, f.onlyNew ? loadSeen() : new Set());
  // Funder comments say what is really offered and whether it can still be won; payout history says whether it gets paid.
  if (authed) pool = await enrichPayouts(await enrichWithFunder(pool, gql), gql);
  const takenCount = f.all ? 0 : pool.filter((b) => b.taken).length;
  const shown = finalize(pool, f);
  const lines = shown.map((b) => `• ${fmtAmount(b)}${b.funder ? ` (${b.funder}, ${fmtStatus(b)}${b.paid === undefined ? "" : `, ${b.paid} paid before`})` : ""} · ${b.repo}${b.stars === undefined ? "" : ` (${fmtStars(b)}★)`} — ${b.title}\n  ${b.url}`);
  const footer = `${shown.length}${f.onlyNew ? " new" : ""} shown · ${spamCount} spam/farm filtered${f.all ? " (shown)" : ""}`
    + (takenCount ? ` · ${takenCount} already awarded hidden` : "")
    + (lowStar ? ` · ${lowStar} on repos under ${minStars}★ hidden${f.minStars === undefined ? " (--min-stars 0 shows them)" : ""}` : "")
    + "\nAMOUNT with ? = only claimed in the issue, not announced by a funder bot · PAID = bounties this repo has paid before"
    + (authed ? "" : "\ntip: set GITHUB_TOKEN or install the gh CLI to raise limits and read verified reward amounts.");
  await deliver(f, shown, "bounties", lines, table(shown), footer);
}

async function contestsMain(f: Flags) {
  let rows = await fetchContests({ all: f.all });
  if (f.onlyNew) rows = splitNew(rows, loadSeen()).fresh;
  if (f.min > 0) rows = rows.filter((c) => (c.prize ?? 0) >= f.min);
  if (f.sort === "fresh") rows.sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt));
  else rows.sort((a, b) => (b.prize ?? -1) - (a.prize ?? -1));
  const shown = rows.slice(0, f.limit);
  const prize = (c: Contest) => (c.prize === null ? "—" : fmtMoney(c.prize, c.currency));
  const lines = shown.map((c) => `• ${prize(c)} · ${c.platform} — ${c.title} (ends ${c.endsAt.slice(0, 10)})\n  ${c.url}`);
  const text = renderTable(["PLATFORM", "PRIZE", "ENDS", "TITLE", "URL"],
    shown.map((c) => [c.platform, prize(c), c.endsAt.slice(0, 10), c.title.slice(0, 46), c.url]));
  await deliver(f, shown, "audit contests", lines, text, `${shown.length}${f.onlyNew ? " new" : ""} ${f.all ? "contests (ended included)" : "open contests"} shown`);
}

/** Notify, then record as seen, then print — so a failed alert is retried on the next run instead of lost. */
async function deliver(f: Flags, shown: { url: string }[], what: string, lines: string[], text: string, footer: string) {
  const webhook = f.notify ?? process.env.REALBOUNTY_WEBHOOK;
  if (webhook && shown.length) await notify(webhook, `realbounty: ${shown.length}${f.onlyNew ? " new" : ""} ${what}`, lines, shown);
  // --new: only what was actually shown counts as seen, so rows cut by --min/--limit come back next run.
  if (f.onlyNew) remember(shown);
  if (f.json) { console.log(JSON.stringify(shown, null, 2)); return; }
  console.log(text);
  console.log("\n" + footer);
}

main().catch((e) => { console.error("error:", e.message); process.exit(1); });
