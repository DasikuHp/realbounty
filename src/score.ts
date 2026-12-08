import type { RawIssue, Bounty, Amount } from "./types.js";

/** Auto-generated title shapes produced by AI bounty-farm repos seen in the wild. */
const SPAM_TITLE = [
  /\[wildcard\]/i,
  /\[radar\]/i,
  /answer\s+\d+\s+linked\s+question/i,
  /\bSN\s+open\s+bounty\b/i,
  /\[bounty\]\s*`[^`]+`\s*[—–-]/i,     // `task phrase` — ... (MisakaNet / bounty-bot style)
];
const SPAM_LABELS = new Set(["radar", "sn", "wildcard"]);

/** A single repo appearing this many times in one pull is a farm. */
export const FARM_DENSITY = 15;
/** This many issues in one repo sharing a title skeleton is treated as a (soft) template cluster. */
export const TEMPLATE_CLUSTER = 5;

// The k suffix must touch the number and end the word ("$8k", not "3 keys"); digits group by comma only.
const AMOUNT_RE =
  /(?:(\$|€|£)\s?)?(\d[\d,]*(?:\.\d+)?)([kK](?![a-zA-Z]))?(?:\s?(USDC|USD|EUR|GBP|DAI|ETH)\b)?/;

export function parseAmount(text: string | null | undefined, source: Amount["source"]): Amount | null {
  if (!text) return null;
  const re = new RegExp(AMOUNT_RE, "g");
  let m: RegExpExecArray | null;
  let fallback: Amount | null = null;
  while ((m = re.exec(text))) {
    const [raw, sym, num, k, code] = m;
    if (!num) continue;
    let value = parseFloat(num.replace(/[,\s]/g, ""));
    if (!isFinite(value) || value <= 0) continue;
    if (k) value *= 1000;
    const currency = code ?? (sym === "€" ? "EUR" : sym === "£" ? "GBP" : sym === "$" ? "$" : "");
    const amt: Amount = { value, currency, raw: raw.trim(), source };
    if (currency) return amt;
    if (!fallback && sym) fallback = amt;
  }
  return fallback;
}

/** Collapse a title to a skeleton so near-identical generated titles cluster together. */
export function skeleton(title: string): string {
  return title
    .toLowerCase()
    .replace(/`[^`]*`/g, "`x`")          // backtick task phrases
    .replace(/https?:\/\/\S+/g, "u")      // urls
    .replace(/[\$€£]\s?\d[\d.,]*\s?k?/g, "$")// money
    .replace(/\b[\w-]+\.[a-z]{1,4}\b/g, "f")// filenames (main.py, a.ts)
    .replace(/\d+/g, "n")                 // numbers
    .replace(/[^a-z\s]/g, " ")            // punctuation/emoji
    .replace(/\s+/g, " ")
    .trim();
}

export function repoFarmCounts(issues: RawIssue[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const it of issues) {
    const repo = it.repository_url.split("/").slice(-2).join("/");
    counts.set(repo, (counts.get(repo) ?? 0) + 1);
  }
  return counts;
}

/** Repos where >= TEMPLATE_CLUSTER issues share one title skeleton. */
export function templateFarms(issues: RawIssue[]): Set<string> {
  const byRepoSkel = new Map<string, number>();
  for (const it of issues) {
    const repo = it.repository_url.split("/").slice(-2).join("/");
    const key = repo + "\u0000" + skeleton(it.title);
    byRepoSkel.set(key, (byRepoSkel.get(key) ?? 0) + 1);
  }
  const farms = new Set<string>();
  for (const [key, n] of byRepoSkel) if (n >= TEMPLATE_CLUSTER) farms.add(key.split("\u0000")[0]);
  return farms;
}

export function scoreIssue(
  it: RawIssue,
  farmCounts: Map<string, number>,
  tmplFarms: Set<string>,
): Bounty {
  const parts = it.repository_url.split("/");
  const repo = parts.slice(-2).join("/");
  const owner = parts[parts.length - 2];
  const labels = (it.labels ?? []).map((l) => l.name);
  const reactions = it.reactions?.total_count ?? 0;
  const titleAmount = parseAmount(it.title + "\n" + (it.body ?? ""), "title");
  const reasons: string[] = [];
  let score = 0;
  let spam = false;

  if (SPAM_TITLE.some((re) => re.test(it.title))) { spam = true; reasons.push("farm: auto-generated title"); }
  if (labels.some((l) => SPAM_LABELS.has(l.toLowerCase()))) { spam = true; reasons.push("farm: spam label"); }
  // Density alone is only a suspicion: real projects also post many bounties, so reputation may lift it.
  const dense = (farmCounts.get(repo) ?? 0) >= FARM_DENSITY;
  const densityOnly = dense && !spam;
  if (dense) { spam = true; reasons.push(`farm: ${farmCounts.get(repo)}+ bounty issues in repo`); }

  if (reactions > 0) { const p = Math.min(reactions, 10); score += p; reasons.push(`+${p} reactions`); }
  if (it.comments > 0) { const p = Math.min(it.comments, 8); score += p; reasons.push(`+${p} comments`); }
  // A self-declared amount in the issue title is NOT trusted (farms fake it); funder-comment amounts are added in enrichment.
  if (titleAmount) reasons.push(`title claims ${titleAmount.raw} (unverified)`);
  const ageDays = (Date.now() - new Date(it.updated_at).getTime()) / 86_400_000;
  if (ageDays < 30) { score += 3; reasons.push("updated <30d"); }
  else if (ageDays > 540) { score -= 3; reasons.push("stale >18mo"); }
  const assigned = (it.assignees?.length ?? 0) > 0;
  if (assigned) { score -= 4; reasons.push("already assigned"); }
  // Soft, not fatal: near-identical repeated titles are common in farms but also in legit bulk posters.
  if (tmplFarms.has(repo)) { score -= 12; reasons.push("repeated-template titles (low trust)"); }
  if (spam) score -= 100;

  return {
    repo, owner, title: it.title, url: it.html_url, labels,
    comments: it.comments, reactions, createdAt: it.created_at, updatedAt: it.updated_at,
    assigned, amount: titleAmount, funder: null, source: "github", score, spam, reasons,
    ...(densityOnly ? { densityOnly } : {}),
  };
}

export function rankBounties(issues: RawIssue[]): Bounty[] {
  const farms = repoFarmCounts(issues);
  const tmpl = templateFarms(issues);
  return issues
    .map((it) => scoreIssue(it, farms, tmpl))
    .sort(cmpBounty);
}

/**
 * How far a bounty can be trusted to pay: 0 = reward announced by a funder that has paid before in
 * this repo, 1 = reward announced but no payout on record, 2 = only a claim in the issue, 3 = spam.
 */
function trustTier(b: Bounty): number {
  if (b.spam) return 3;
  if (b.amount?.source !== "funder") return 2;
  return (b.paid ?? 0) > 0 ? 0 : 1;
}

/** Most trustworthy first, then by score. Spam always last. */
export function cmpBounty(a: Bounty, b: Bounty): number {
  return trustTier(a) - trustTier(b) || b.score - a.score;
}
