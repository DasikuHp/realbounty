import { parseAmount } from "./score.js";

/** A public audit contest, normalised across platforms. */
export interface Contest {
  platform: "sherlock" | "code4rena" | "cantina";
  title: string;
  url: string;
  prize: number | null;
  currency: string;
  startsAt: string; // ISO 8601
  endsAt: string;   // ISO 8601
}

const iso = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString();
const list = (x: unknown): any[] => (Array.isArray(x) ? x : []);

export function parseSherlock(json: any): Contest[] {
  return list(json?.items).filter((c) => !c.private && c.starts_at && c.ends_at).map((c) => ({
    platform: "sherlock", title: c.title, url: `https://audits.sherlock.xyz/contests/${c.id}`,
    prize: typeof c.prize_pool === "number" ? c.prize_pool : null, currency: c.token ?? "",
    startsAt: iso(c.starts_at), endsAt: iso(c.ends_at),
  }));
}

export function parseCode4rena(json: any): Contest[] {
  return list(json?.data?.audits).filter((a) => a.codeAccess === "public" && a.startTime && a.endTime).map((a) => {
    const amount = parseAmount(a.formattedAmount, "title"); // "$22,000 in USDC"
    return {
      platform: "code4rena", title: a.title, url: `https://code4rena.com/audits/${a.slug}`,
      prize: amount?.value ?? null, currency: amount?.currency ?? "",
      startsAt: a.startTime, endsAt: a.endTime,
    };
  });
}

export function parseCantina(json: any): Contest[] {
  return list(json).filter((c) => c.kind === "public_contest" && c.timeframe?.start && c.timeframe?.end).map((c) => ({
    platform: "cantina", title: c.company?.name ? `${c.company.name}: ${c.name}` : c.name, url: c.url,
    prize: Number(c.totalRewardPot) || null, currency: c.currencyCode ?? "",
    startsAt: c.timeframe.start, endsAt: c.timeframe.end,
  }));
}

const SHERLOCK = "https://mainnet-contest.sherlock.xyz/contests?per_page=100";

/** Each platform's public JSON feed. Sherlock's list is unordered, so open contests are asked for by status. */
const SOURCES: { platform: Contest["platform"]; urls: (all: boolean) => string[]; parse: (json: any) => Contest[] }[] = [
  { platform: "sherlock", urls: (all) => (all ? [SHERLOCK] : [`${SHERLOCK}&status=RUNNING`, `${SHERLOCK}&status=CREATED`]), parse: parseSherlock },
  { platform: "code4rena", urls: () => ["https://code4rena.com/api/v1/audits?perPage=100"], parse: parseCode4rena },
  { platform: "cantina", urls: () => ["https://cantina.xyz/api/v0/competitions"], parse: parseCantina },
];

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { accept: "application/json", "user-agent": "realbounty" }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Contests that have not ended yet (running or upcoming); with `all`, also the ended ones each feed returns.
 * A platform that fails is reported through `warn` and skipped.
 */
export async function fetchContests(
  opts: { all: boolean; now?: number },
  getJson: (url: string) => Promise<any> = fetchJson,
  warn: (message: string) => void = (m) => process.stderr.write(`warning: ${m}\n`),
): Promise<Contest[]> {
  const now = opts.now ?? Date.now();
  const byUrl = new Map<string, Contest>();
  await Promise.all(SOURCES.map(async (s) => {
    try {
      for (const url of s.urls(opts.all)) for (const c of s.parse(await getJson(url))) byUrl.set(c.url, c);
    } catch (e) {
      warn(`${s.platform} contests unavailable (${(e as Error).message})`);
    }
  }));
  return [...byUrl.values()].filter((c) => opts.all || Date.parse(c.endsAt) > now);
}
