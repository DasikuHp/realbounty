export interface RawIssue {
  title: string;
  html_url: string;
  repository_url: string;
  state: string;
  created_at: string;
  updated_at: string;
  comments: number;
  reactions?: { total_count?: number };
  labels: { name: string }[];
  body?: string | null;
  assignees?: unknown[];
}

export interface Amount {
  value: number;            // numeric, currency-naive (k expanded)
  currency: string;         // "$", "EUR", "USDC", ...
  raw: string;              // original match
  source: "funder" | "title"; // "funder" = from Algora/Opire bot comment (trusted)
}

export interface Bounty {
  repo: string;
  owner: string;
  title: string;
  url: string;
  labels: string[];
  comments: number;
  reactions: number;
  createdAt: string;
  updatedAt: string;
  assigned: boolean;
  amount: Amount | null;    // best amount (funder comment preferred over title)
  funder: string | null;    // "algora" | "opire" | "gitpay" | ... when known
  source: string;           // where it was found: "github", "algora", ...
  stars?: number;           // repo reputation (filled by enrichment)
  archived?: boolean;
  repoCreatedAt?: string;
  repoPushedAt?: string;
  attempts?: number;        // people working on it, per the funder bot (filled by enrichment)
  prs?: number;             // pull requests already submitted that claim the reward
  taken?: boolean;          // merged or already paid: nothing left to win
  paid?: number;            // bounties the funder has actually paid out in this repo
  score: number;
  spam: boolean;
  densityOnly?: boolean;    // hidden only for "many bounties in one repo"; repo reputation may lift it
  reasons: string[];
}
