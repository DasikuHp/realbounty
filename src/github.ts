import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { RawIssue, Bounty } from "./types.js";
import type { Comment } from "./funder.js";
import { parseFunderAmount, parseBountyStatus } from "./funder.js";
import { cmpBounty } from "./score.js";

const API = "https://api.github.com";
const pexec = promisify(execFile);

/** Label strings that real funders attach (Algora uses the first). */
export const DEFAULT_LABELS = ['💎 Bounty', '💰 Bounty', 'bounty'];

/**
 * Funder bots as GitHub Apps: `commenter:<app>` finds every open issue the bot has commented on,
 * labelled or not. (An `involves:<org>` query finds only a handful, some with no bot comment at all.)
 *
 * Only Algora's bot is used for discovery. Opire's bot (`app/opirebot`) also answers `/try` on issues
 * that have no reward at all, so its comments mostly lead to throwaway copies of popular repos:
 * measured on 2026-12-07 it found about 108 issues, of which 2 carried a real reward. Opire rewards
 * on labelled issues are still read and verified (see funder.ts).
 */
export const FUNDER_COMMENTERS = ['app/algora-pbc'];

export interface Query { q: string; pages: number }

/** Build the GitHub search queries used to find real bounties; funder-bot queries may span several pages. */
export function buildQueries(labels: string[], extraQuery?: string, funderPages = 1): Query[] {
  const suffix = ["is:issue", "is:open", extraQuery].filter(Boolean).join(" ");
  const byLabel = labels.map((l) => ({ q: `label:"${l}" ${suffix}`, pages: 1 }));
  const byFunder = FUNDER_COMMENTERS.map((h) => ({ q: `commenter:${h} ${suffix}`, pages: funderPages }));
  return [...byLabel, ...byFunder];
}

export interface SearchOpts {
  labels?: string[];
  perLabel?: number;   // results per page (max 100)
  funderPages?: number; // pages to read per funder-bot query (default 1; each page is one search request)
  extraQuery?: string; // e.g. 'language:TypeScript'
}

/** A GET against the GitHub REST API; the transport (fetch or the gh CLI) is the caller's choice. */
export type Getter = (path: string, params: Record<string, string>) => Promise<any>;

function headers(token?: string): Record<string, string> {
  const h: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "realbounty",
    "x-github-api-version": "2022-11-28",
  };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}

/** GET through fetch, optionally authenticated with a token. */
export async function apiGet(path: string, params: Record<string, string>, token?: string): Promise<any> {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(API + path + (qs ? "?" + qs : ""), { headers: headers(token) });
  if (res.status === 403 || res.status === 429) {
    const reset = res.headers.get("x-ratelimit-reset");
    throw new Error(`GitHub rate limit hit${reset ? ` (resets ${new Date(+reset * 1000).toLocaleTimeString()})` : ""}. Set GITHUB_TOKEN to raise it.`);
  }
  if (!res.ok) throw new Error(`GitHub GET ${path} failed: ${res.status} ${res.statusText}`);
  return res.json();
}

/** Same GET, but through the gh CLI (reuses its auth; works behind proxies). */
export async function apiGetGh(path: string, params: Record<string, string>): Promise<any> {
  const args = ["api", "-X", "GET", path.replace(/^\//, "")];
  for (const [k, v] of Object.entries(params)) args.push("-f", k + "=" + v);
  const { stdout } = await pexec("gh", args, { maxBuffer: 20 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function ghAvailable(): Promise<boolean> {
  try { await pexec("gh", ["auth", "status"]); return true; } catch { return false; }
}

export function getter(opts: { useGh?: boolean; token?: string }): Getter {
  return opts.useGh ? (p, q) => apiGetGh(p, q) : (p, q) => apiGet(p, q, opts.token);
}

async function searchPage(q: string, per: number, page: number, get: Getter): Promise<RawIssue[]> {
  const data = (await get("/search/issues", { q, sort: "updated", order: "desc", per_page: String(per), page: String(page) })) as { items?: RawIssue[] };
  return data.items ?? [];
}

/** Query every label and funder, and merge, de-duplicating by issue URL. */
export async function searchBounties(opts: SearchOpts, get: Getter): Promise<RawIssue[]> {
  const labels = opts.labels?.length ? opts.labels : DEFAULT_LABELS;
  const seen = new Map<string, RawIssue>();
  const per = Math.min(opts.perLabel ?? 50, 100);
  for (const { q, pages } of buildQueries(labels, opts.extraQuery, opts.funderPages)) {
    for (let page = 1; page <= pages; page++) {
      const items = await searchPage(q, per, page, get);
      for (const it of items) if (!seen.has(it.html_url)) seen.set(it.html_url, it);
      if (items.length < per) break; // last page
    }
  }
  return [...seen.values()];
}

/** `owner/name`, restricted to the characters GitHub allows, so it is safe to embed in a query. */
export const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;

/** GraphQL arguments selecting a repository: `owner:"o",name:"n"`. */
export function repoArgs(repo: string): string {
  const [owner, name] = repo.split("/");
  return `owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}`;
}

const COMMENT_BATCH = 15;
const COMMENT_FIELDS = "nodes{id author{login __typename} body}";

interface CommentNode { id: string; author?: { login?: string; __typename?: string } | null; body?: string }

/** GraphQL names a bot `algora-pbc`; REST (and everything downstream) calls it `algora-pbc[bot]`. */
function toComment(n: CommentNode): Comment {
  const type = n.author?.__typename;
  const login = n.author?.login ?? "";
  return { user: { login: type === "Bot" ? `${login}[bot]` : login, type }, body: n.body ?? "" };
}

/**
 * Read the comments of many issues in a few requests: the first 100 and the last 30 of each,
 * 15 issues per GraphQL request. Keys are `owner/name#number`. A batch that fails is reported
 * through `warn` and left out.
 */
export async function fetchCommentsBatch(
  issues: { repo: string; number: number }[],
  gql: Gql,
  warn: (message: string) => void = (m) => process.stderr.write(`warning: ${m}\n`),
): Promise<Map<string, Comment[]>> {
  const out = new Map<string, Comment[]>();
  const valid = issues.filter((i) => REPO_NAME.test(i.repo) && Number.isInteger(i.number));
  for (let at = 0; at < valid.length; at += COMMENT_BATCH) {
    const chunk = valid.slice(at, at + COMMENT_BATCH);
    const parts = chunk.map((i, k) =>
      `i${k}:repository(${repoArgs(i.repo)}){issue(number:${i.number}){head:comments(first:100){${COMMENT_FIELDS}} tail:comments(last:30){${COMMENT_FIELDS}}}}`);
    let data: Record<string, any> | undefined;
    try {
      data = (await gql(`query{${parts.join(" ")}}`)).data;
    } catch (e) {
      warn(`could not read issue comments (${(e as Error).message.split("\n")[0]})`);
      continue;
    }
    chunk.forEach((i, k) => {
      const issue = data?.[`i${k}`]?.issue;
      if (!issue) return;
      const byId = new Map<string, CommentNode>();
      for (const n of [...(issue.head?.nodes ?? []), ...(issue.tail?.nodes ?? [])]) byId.set(n.id, n);
      out.set(`${i.repo}#${i.number}`, [...byId.values()].map(toComment));
    });
  }
  return out;
}

const issueNo = (url: string) => parseInt(url.split("/").pop() ?? "", 10);

/**
 * Extra score for the size of a verified reward: +3 per doubling above $25, capped ($50 → 3,
 * $200 → 9, $1,000 → 16). Sized so a big untouched reward outranks a small one with more chatter.
 */
const amountBonus = (value: number) => Math.min(24, Math.max(0, Math.round(3 * Math.log2(value / 25))));

/**
 * Read every candidate's funder-bot comments to attach the verified reward and how contested it is
 * (people attempting it, PRs already claiming it, already awarded), then re-rank.
 */
export async function enrichWithFunder(bounties: Bounty[], gql: Gql): Promise<Bounty[]> {
  const targets = bounties.filter((b) => !b.spam && Number.isInteger(issueNo(b.url)));
  const comments = await fetchCommentsBatch(targets.map((b) => ({ repo: b.repo, number: issueNo(b.url) })), gql);
  for (const b of targets) {
    const thread = comments.get(`${b.repo}#${issueNo(b.url)}`) ?? [];
    const found = parseFunderAmount(thread);
    if (found) {
      b.amount = found.amount;     // trusted amount overrides any title claim
      b.funder = found.funder;
      b.score += 8 + amountBonus(found.amount.value);
      b.reasons.push(`verified ${found.funder} bounty ${found.amount.raw}`);
    }
    const status = parseBountyStatus(thread);
    if (!status) continue;
    Object.assign(b, status);
    if (status.taken) b.reasons.push("already merged or awarded");
    else if (status.prs) { b.score -= 5 * Math.min(status.prs, 4); b.reasons.push(`${status.prs} PR(s) already claim it`); }
    else if (status.attempts) { b.score -= 2 * Math.min(status.attempts, 4); b.reasons.push(`${status.attempts} people attempting it`); }
    else if (found) { b.score += 6; b.reasons.push("nobody working on it yet"); }
  }
  return [...bounties].sort(cmpBounty);
}

/** A GraphQL query against GitHub; resolves to the raw `{ data, errors }` response. */
export type Gql = (query: string) => Promise<any>;

async function gqlFetch(query: string, token?: string): Promise<any> {
  const res = await fetch(API + "/graphql", { method: "POST", headers: { ...headers(token), "content-type": "application/json" }, body: JSON.stringify({ query }) });
  if (!res.ok) throw new Error(`GitHub GraphQL failed: ${res.status} ${res.statusText}`);
  return res.json();
}

async function gqlGh(query: string): Promise<any> {
  try {
    const { stdout } = await pexec("gh", ["api", "graphql", "-f", "query=" + query], { maxBuffer: 20 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (e) {
    // gh exits non-zero when any alias fails to resolve, but still prints the partial response.
    const partial = (e as { stdout?: string }).stdout;
    if (partial) { try { return JSON.parse(partial); } catch { /* fall through */ } }
    throw e;
  }
}

export function gqlClient(opts: { useGh?: boolean; token?: string }): Gql {
  return opts.useGh ? gqlGh : (q) => gqlFetch(q, opts.token);
}
