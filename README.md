# realbounty

Find genuinely funded open-source bounties from your terminal, ranked by repo reputation, and **filter out the AI-generated bounty-farm spam** that now floods GitHub's bounty labels. It can also list open audit contests and push new finds to Slack or Discord.

As of late 2026 the public bounty boards are hard to use: aggregator APIs come back empty, and searching GitHub's `💎 Bounty` / `bounty` labels returns mostly *bounty farms* — repos with hundreds of auto-generated issues (`[wildcard] …`, `` `task phrase` — answer N linked question(s) ``, templated `[ Bounty $8k ] Fix main.py …`) that no one ever pays. `realbounty` does the filtering for you and surfaces the real, claimable work.

In an authenticated run on 2026-12-07 it pulled 364 issues, hid 235 of them as farm spam and 63 more on repos under 50★, and left 66. Of those, 41 had a bot-verified amount: 8 were already awarded (hidden), 25 already had pull requests claiming them, 2 had people attempting them, and 6 were untouched — a $1,000 one on `coollabsio/coolify` (68k★, 20 bounties paid before) at the top. The whole run took 22 seconds.

```
AMOUNT  PAID  STATUS    STARS  REPO                TITLE
$1k     20×   free      68.0k  coollabsio/coolify  [Enhancement]: Project-specific members
$150    91×   free      4.4k   zio/zio             ZIO.timeoutTO has tremendous overhead
$300    3×    1 PR      59.5k  go-gitea/gitea      Add inline comments on commits
$250    4×    26 PRs    33.7k  onyx-dot-app/onyx   Jira Service Management Connector
$10k?   ·     ·         3.6k   commaai/opendbc     [$10k bounty] Ford F-150 2026 (TRON) support
```

`PAID` is how many bounties that repo has really paid out, `STATUS` is whether you can still win this one, and a `?` after the amount means it is only claimed in the issue, not announced by a funder bot.

## What makes it different

- **Can you still win it?** It reads the funder bot's attempt table and follow-up comments on every candidate: how many people are attempting it, how many pull requests already claim it, and whether it has been merged or awarded. Awarded bounties are hidden; contested ones are ranked down.
- **Do they actually pay?** For each repo it counts the issues where the funder bot announced a payout ("@user has been awarded $N"). A funder that has paid before ranks above any announced amount from one that never has — however large.
- **Two sources, not one.** It searches GitHub's bounty labels **and** every open issue Algora's bot has commented on (`commenter:app/algora-pbc`) — which finds funded bounties even when the issue has no label.
- **Reputation ranking.** It looks up every candidate repo's stars, age and archived state (one GraphQL request per 50 repos, cached for 6 hours) and ranks real projects up. A brand-new, starless repo posting bounties is treated as a farm; an archived repo is dropped.
- **Verified rewards.** It reads the issue's comments for the funder bot's own announcement and shows **that** amount. Only the exact bot accounts count (`algora-pbc[bot]`, `opirebot[bot]`), and only their announcement comments — a human with a similar login, or the bot saying "this issue has no reward yet", does not. A self-declared amount in a title is treated as untrusted — farms fake it.
- **Farm detection.** Known auto-generated title shapes, spam labels (`radar`, `sn`, `wildcard`), an abnormal density of bounty issues in one repo, and near-identical templated titles are filtered or down-ranked.
- **Alert mode.** `--new` prints only rows it has not shown you before, and `--notify` posts them to a webhook, so a cron job delivers just the fresh ones.
- **Audit contests.** `--contests` lists open contests from Sherlock, Code4rena and Cantina.

## Install

```sh
npm install -g --allow-remote=root https://github.com/DasikuHp/realbounty/releases/download/v0.4.0/realbounty-0.4.0.tgz
```

It is not on the npm registry yet; the command above installs the prebuilt package from the GitHub release. `--allow-remote=root` is needed on npm 12, which refuses tarball URLs by default; older npm versions accept the flag too. Requires Node >= 22.

## Usage

```sh
realbounty                          # top real bounties, reputation-ranked
realbounty --lang Rust --min 200    # Rust, parsed amount >= 200
realbounty --min-stars 500          # only well-established repos (default floor: 50)
realbounty --min-stars 0            # include near-starless repos too
realbounty --sort value             # score (default) | value | stars | fresh
realbounty --new                    # only what it has not shown you before
realbounty --new --notify <url>     # ...and post it to Slack / Discord / any JSON webhook
realbounty --contests               # open audit contests instead of bounties
realbounty --json                   # machine-readable
realbounty --all                    # include everything it hides: farms, awarded bounties, tiny repos
realbounty --help
```

Auth (recommended — raises rate limits and unlocks verified amounts + reputation):

- Set `GITHUB_TOKEN`, **or**
- have the [`gh`](https://cli.github.com) CLI logged in and pass `--gh` (auto-selected when no token). The `gh` path also works behind corporate proxies.

Without auth it still runs, but it reads one page per source, shows no stars, and trusts no amounts.

## Alerts

`--new` keeps a list of what it has already shown (in `~/.local/state/realbounty`, or `$REALBOUNTY_STATE`). Only rows that were actually shown are recorded, so anything cut off by `--limit` or `--min` comes back on the next run instead of being lost.

`--notify <url>` (or the `REALBOUNTY_WEBHOOK` environment variable) POSTs the shown rows:

| Webhook host | Payload |
|---|---|
| `hooks.slack.com` | `{ "text": … }` |
| `discord.com` | `{ "content": … }`, cut to Discord's 2000 characters with an "…and N more" line |
| anything else | `{ "text": …, "items": [ …the rows as JSON… ] }` |

Nothing is sent when there are no rows. If the webhook rejects the message the command exits 1 and records nothing as seen, so the next run retries.

Cron example — a daily Slack message with new bounties of $200+ on 500★+ repos:

```sh
0 9 * * *  REALBOUNTY_WEBHOOK=https://hooks.slack.com/services/... realbounty --new --min 200 --min-stars 500
```

There is no built-in email: it would need an SMTP dependency, and this tool has none. For email, point `--notify` at a service that turns a JSON webhook into mail.

## Audit contests

```sh
realbounty --contests                 # contests that have not ended yet
realbounty --contests --min 50000     # prize pool >= 50000
realbounty --contests --all --sort fresh   # include ended ones, newest first
```

Sources are the platforms' public JSON feeds: Sherlock, Code4rena and Cantina. Private and invite-only contests are skipped. `--new`, `--notify`, `--json` and `--limit` work the same as for bounties. No GitHub auth is needed.

## How "real vs farm" is decided

| Signal | Effect |
|---|---|
| Funder-bot announcement (Algora / Opire) with an amount | **verified amount**, ranked up; more for bigger rewards |
| Repo has paid bounties before (≥ 10 / ≥ 3 / ≥ 1) | ranked above every funder with no payout on record |
| Verified amount but the repo has never paid one | ranked below proven payers, and down |
| Already merged or awarded | hidden |
| Pull requests already claim it | ranked down, more per PR |
| People attempting it | ranked down slightly |
| Verified and nobody working on it | ranked up |
| Repo ≥ 2000★ / ≥ 300★ / ≥ 50★ | strong / medium / small boost |
| Repo archived | hidden |
| Repo under 50★ | hidden by default (`--min-stars 0` shows them) |
| Repo < 120 days old and < 50★ | farm (hidden) |
| Title like `[wildcard]`, `… — answer N linked question(s)`, `` `task` — … `` | farm (hidden) |
| Spam label (`radar`, `sn`, `wildcard`) | farm (hidden) |
| ≥ 15 bounty issues in one repo per pull | hidden, **unless** the repo has ≥ 1000★ and is ≥ 1 year old |
| ≥ 5 near-identical templated titles in one repo | down-ranked (not hidden) |
| Amount only in the issue title | shown as unverified, not rewarded |
| Reactions / comments / updated recently | ranked up |
| Already assigned | ranked down |

Repos under 50★ are hidden by default because a funder bot's comment only shows that a reward was announced, not that anyone will pay it: in the run above a 1★ repo carried an announced $10,000 bounty. The footer says how many rows the floor hid. It needs star counts, so it only applies when authenticated.

The density rule is strict on purpose: farms collect stars quickly (one had 569★ at seven months old), so a repo needs both an audience and a year of history before "many bounties" stops counting against it. The repeated-title rule only down-ranks, because only a human can tell a legitimate bulk poster from a farm.

## Limitations (honest)

- GitHub's search API is the only live bounty source. Algora's own API returns no open bounties, and Opire/IssueHunt render client-side.
- `STATUS` and `PAID` come from Algora's bot comments, so they are blank for bounties that only carry a label. A counted pull request may since have been closed or abandoned — `26 PRs` means 26 were submitted, not that 26 are still open — so open the issue before deciding. Only the first 100 and last 30 comments of an issue are read. When the bot's announcement comment has been deleted (19 of the 66 rows in the run above), the amount stays unverified even though `STATUS` still shows the claims.
- `PAID` counts issues in that repo where the bot announced a payout. It says the funder has paid before, not that this bounty will be paid.
- Verified amounts, stars and the density exception all need API access, so run it authenticated (`GITHUB_TOKEN` or `gh`).
- Amounts are compared as plain numbers; currencies are not converted.
- Audit contests: on 2026-12-07 none of the three platforms had an open contest, so the open-contest path is covered by tests on recorded data, and the parsing was checked live only against ended contests (`--contests --all`). Code4rena's feed lists nothing newer than May 2026; whether it would list a running audit is unconfirmed. CodeHawks blocks automated requests and is not included.
- It finds opportunities; it does not claim or submit them.

## Development

```sh
npm install
npm test        # vitest, 90 tests
npm run build   # tsc -> dist/
npm run dev     # build, then run
```

Zero runtime dependencies. MIT licensed.
