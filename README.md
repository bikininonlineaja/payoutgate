# PayoutGate

**The milestone was "hit." Should the program pay?**

PayoutGate is a milestone-verification agent for people who run grant, incentive, or liquidity programs on Solana. A project claims a volume tier for a pool registered in the program. Raw volume is the easy number to reach and the wrong one to pay on. The operator freezes the policy and starts the shift; from there the agent works the claim queue claim by claim, with no further input until the queue finishes, and ends each claim in **PAY**, **HOLD**, or **MANUAL** with a downloadable evidence pack.

**Not a token scanner: a claim verifier.** PayoutGate does not score a token or recommend a trade. It takes a volume claim for a registered Solana pool, checks it against a policy frozen and hashed before the tape is read, spends a bounded trade-data budget only if raw volume passes, and abstains with MANUAL instead of inventing an eligible figure when the tape does not close.

Built by Bikinin Online during the CoinGecko × Superteam Long Tail hackathon (AI Agents track), from scratch during the hackathon window.

**Live app:** https://payoutgate-eta.vercel.app — press **Run the shift** in the first screen. The snapshot shift needs no API key; a live RAYCAT claim through the deployed route was verified on 2026-12-13 (below).

![First screen: the question, the run button, and the three snapshot verdicts](docs/screenshots/desktop-hero.svg)

## Why this job exists

Milestone-based funding is an established Solana pattern: the Solana Foundation describes milestone-based grants and asks for clear, measurable funding milestones (https://solana.org/grants-funding). Volume-linked rewards likewise publish qualifying rules and a review step before final payout — Katana Perps' August 2026 competition stepped its pool up at volume thresholds, paid on qualified volume, disqualified wallets showing evidence of wash trading, and allowed up to seven days for review and final calculations (https://katana.network/blog/billion-dollar-milestone). PayoutGate addresses a narrower, still-unvalidated case: a small or community program that has registered a Solana pool and frozen a volume policy, but has no internal pipeline to recompute the eligible tape. It does not claim that either program uses or needs it.

That distinction matters: the wash-trading rule above was Katana's program rule. PayoutGate itself never labels wash trading, fraud, or intent — it reports observed concentration and applies the cap and anomalous-trade rules the operator froze in advance. No operator has validated this exact tool, and large programs may already have internal or native pipelines.

### What it is not

- **Not a token scanner or due-diligence score.** There is no token score, collapse probability, or trade recommendation. The derived figure is eligible volume under one program's frozen policy.
- **Not an incident recorder.** It does not watch pools between runs or file a report after liquidity is pulled; it decides a payment claim for a period that has already happened.
- **Not a wallet or execution agent.** It holds no wallet, signs nothing, and moves no money. PAY is a recommendation with receipts for a human operator.
- **Not an LLM wrapper or an MCP server.** The decision loop is deterministic code, and the machine interface is plain HTTP. A language model does not get to type an eligible-volume figure.

## The demo shift (real data, labelled scenario)

Demo scenario with real tokens, real pools treated as registered in a demo program, and real CoinGecko data — not a real grant, and nobody applied for anything. The three cases were selected after screening daily OHLCV for pools near a ladder rung, so this is a labelled demo queue, not a random sample.

One policy, frozen on 2026-12-13 before any gate API call and hashed (SHA-256) into every evidence pack:

- Period 2026-12-06 to 2026-12-12 UTC.
- **Tier ladder, not a bespoke target:** $25,000 / $50,000 / $100,000 / $250,000 / $500,000 / $1,000,000 / $2,500,000. The claimed tier is the highest rung raw OHLCV volume reaches.
- At least 5 active days at ≥ $500 daily OHLCV volume.
- Pool created at or before `2026-11-29T00:00:00Z` (period start minus 7 days, inclusive).
- `is_anomalous` trades excluded; each `tx_from_address` counts at most 5% of the claimed tier. The 5% cap is program policy declared in advance, not an industry standard.
- Trade budget 15 pages × 300 — a cost/latency choice. Open pagination means MANUAL, never an invented figure.

Recomputed by the engine from the bundled snapshot (no verdict is stored in the data; the tests assert these cents):

| Claim | Raw OHLCV | Tier reached | Tape | Eligible | Decision |
|---|---:|---:|---|---:|---|
| RAYCAT / RAY | $54,477.59 | $50,000 | 717 trades, $55,245.91 raw, closed | $42,180.64 | **HOLD** |
| Tokabu / SOL | $63,419.64 | $50,000 | 1,100 trades, $63,446.89 raw, 105 anomalous ($27.24), closed | $51,945.74 | **PAY** |
| JOB / SOL | $6,830,945.79 | $2,500,000 | 15 pages / 4,500 trades, cursor still open, ~6 hours of the week covered | not claimed | **MANUAL** |

RAYCAT's self-check is shown, not hidden: trades minus OHLCV = $768.32 (+1.41%, the difference of the cent-rounded totals; rounded parts can differ from a rounded total by a cent, as Tokabu's bridge does). Cap sensitivity is shown as post-decision exploration — a 10% cap would flip RAYCAT to $51,676.97 eligible, which is exactly why the cap must be frozen before the tape is seen. Concentration is observed concentration, not proof of wash trading or any wrongdoing.

![The claim queue after a shift: HOLD, PAY, MANUAL](docs/screenshots/desktop-shift.svg)
![RAYCAT trace and decision with the raw-to-eligible bridge](docs/screenshots/desktop-decision.svg)
![Mobile claim queue and operator handoff](docs/screenshots/mobile-shift.svg)

## How the agent works (deterministic, on purpose)

There is no LLM in the loop, and the product says so. A payout decision must be reproducible from the same policy and the same data, cent for cent; a language model does not get to invent eligible volume. The planner is plain code in `lib/engine.ts`, and the trace in the UI is the real engine running, paced only so a human can read it.

What "agent" means here, precisely: the operator presses **Run the shift** (or submits one live claim / calls the HTTP endpoint). From that start, the agent takes each claim through a branching loop with a declared tool budget and no further input:

1. `freeze_policy` — canonical policy JSON + SHA-256, before any data is read.
2. `verify_pool` — mint must be one side of the registered pool; pool-age cutoff applied. Mismatch or missing data is MANUAL; a too-young pool is HOLD with no drill.
3. `ohlcv_day` — raw volume, active days, highest ladder rung reached. Missing candles are never filled with zeros (MANUAL).
4. Branch: raw fails or too few active days → **HOLD immediately, zero trade calls**. Raw passes → only then spend the budget.
5. `trades_range` — paginated `trades/range` page by page. Cursor still open at the budget → **MANUAL with no eligible figure**. An empty closed tape is MANUAL, not zero.
6. `self_check` — OHLCV vs trade-tape totals, difference reported.
7. `eligible` — anomalous rows out, per-`tx_from_address` cap applied.
8. `decide` — PAY / HOLD / MANUAL, plus JSON and Markdown evidence packs with policy hash, trace, provenance (endpoint + fetch time per response), top senders, and limits.

Queue behaviour, tested: one claim's tool failure escalates that claim to MANUAL and the rest of the queue still runs; an upstream 429 stops the whole shift at once and is never retried; a repeated trade page is MANUAL, not double-counted volume. A finished shift ends with an operator handoff (a next action per claim) and a downloadable shift report, JSON and Markdown.

It is not scheduled, it does not watch anything between runs, it holds no wallet, and it moves no money. PAY is a recommendation with receipts.

### Agent as a tool: `POST /api/agent/run`

Plain HTTP, documented here — not an MCP server, and not claimed as one.

```bash
BASE=https://payoutgate-eta.vercel.app
curl -X POST "$BASE/api/agent/run" -H 'content-type: application/json' -d '{
  "mint": "CFNRDaxFcvRwRSNnA5cHrCCr6AHhk9dNkHWpRUjNupFL",
  "pool": "987VwvJZ5FRjWCY9ZwC2tRUGL8FbMT1aF4pUrT7XjPjD",
  "start": "2026-12-06", "end": "2026-12-12",
  "tiersUsd": [25000,50000,100000,250000,500000,1000000,2500000],
  "capPctOfTier": 5, "minActiveDays": 5, "pageBudget": 15,
  "activeDayMinUsd": 500, "minPoolAgeDays": 7
}'
```

Returns `{ result, evidence, evidenceMarkdown }`. A queue is `{ "claims": [claim, ...] }` with 1–3 claims, validated before any fetch, worked claim by claim inside one shared 45-second time budget, and returned as `{ results, report, reportMarkdown }`; one claim's tool failure becomes that claim's MANUAL instead of killing the queue. Strict intake (base58 addresses, closed UTC period of 1–30 days, bounded tiers/cap/budget), an in-memory per-client guard (12 live claim runs per rolling 10 minutes per instance — a quota speed bump, not a global limit), immediate stop on upstream 429, OHLCV/tape 404s decided MANUAL rather than read as zero, and clean 400/404/429/502/503 errors. Without a server key it returns 503 "not configured" and the snapshot shift still works. The live form takes the same tier ladder and can load the RAYCAT example claim.

## How Coingecko API is used

CoinGecko onchain data (GeckoTerminal) is the entire evidence base; there is no other data source.

- `GET /api/v3/onchain/networks/solana/pools/{pool}?include=base_token,quote_token,dex` — verify the registered pool, its two mints, DEX, and `pool_created_at`.
- `GET /api/v3/onchain/networks/solana/pools/{pool}/ohlcv/day?aggregate=1&currency=usd&include_empty_intervals=true` — raw daily volume, active days, ladder rung.
- `GET /api/v3/onchain/networks/solana/pools/{pool}/trades/range?from=…&to=…&per_page=300&include_anomalous=true` — the paginated tape: `block_timestamp`, `tx_hash` (repeated-page guard only, never copied into a result), `tx_from_address`, `volume_in_usd`, `is_anomalous`, `meta.next_cursor`. Anomalous rows are requested so they are visible and counted before exclusion.

The bundled snapshot (`data/*.json`, captured 2026-12-13T07:17:28Z–07:22:05Z; demo pool metadata came from the token-pools and trending-pools responses named in each evidence pack's provenance, live claims use the pool endpoint above) stores the fields the engine uses, with endpoint and fetch time per response. No API key and no pagination cursor values are stored — only whether a cursor was open. RAYCAT and Tokabu are recomputed from stored trade rows; JOB is decided from stored pagination evidence (15 page summaries, cursor open), because the honest answer there is MANUAL. Live calls are server-side only; the key is a header, never in a URL, result, trace, or log, and cursor values never leave the tool loop.

On-chain data powered by [GeckoTerminal](https://www.geckoterminal.com) (CoinGecko API). Decisions and eligible-volume figures are PayoutGate calculations, not CoinGecko fields.

## How Solana is used

The work is Solana-native: registered Solana DEX pools, Solana mints, and the actual onchain trade tape of those pools (senders, timestamps, USD volume, anomalous flags) from CoinGecko's Solana onchain endpoints. No wallet connection or transaction is required or wanted — a verification agent that could move money would be a worse design for this job. Each decision links the pool and mint to Solana Explorer, and the evidence pack names them so anyone can re-check the same pool through the API.

## Setup

Node 18.18+ (Next.js 15).

From a clean checkout of this repository (the lockfile is included):

```bash
npm ci
npm test          # 27 tests: gate cents, branches, queue failure isolation, 429 stop, parsers, intake, guard
npm run build
npm start         # then open http://localhost:3000
```

The snapshot shift needs no key. For live claims, copy `.env.example` to `.env.local` and set a server-side key:

```
COINGECKO_API_KEY=
```

Never commit a real key. On Vercel, set `COINGECKO_API_KEY` in the project's environment variables.

## Limits, stated plainly

- One pool registered in a program, never a token total across all pools. That registered pool is the scope of the claim, and it is the only scope this data proves.
- The per-address cap is program policy, not an industry standard and not a finding about anyone. A different frozen cap can change a verdict; the sensitivity row shows by how much.
- `tx_from_address` is a transaction sender, not a unique person: one actor can use many addresses, and aggregators can compress many people into few.
- Concentration is not proof of wash trading, fraud, or intent. PayoutGate never applies those labels to anyone.
- `is_anomalous` is CoinGecko's flag, applied as returned.
- The page budget is a cost/latency choice; MANUAL means the budget ran out, not that data does not exist. A human can raise it.
- OHLCV and trades can differ slightly; the self-check reports the difference and the decision uses the closed tape.
- Real operator demand is unvalidated. Large programs may measure from internal pipelines; this is for small and community programs without one.
- Live route status, plainly: one live claim was verified end to end on the deployment on 2026-12-13T08:05:06Z — the README RAYCAT claim returned HTTP 200 in 2.98 seconds, five CoinGecko responses (pool, OHLCV, three trade pages, cursor omitted from provenance), HOLD with $54,477.59 raw against the $50,000 tier, 717 trades, and $42,180.64 eligible, matching the snapshot cent for cent. The same claim was run once more on the final deployment at 2026-12-13T08:07:46Z (HTTP 200, 2.38 seconds, same HOLD and figures). That is one verified historical claim, not a guarantee for every pool; the no-key, invalid-input, parser, pagination, 404, and 429 paths are unit-tested.
- Attribution is the linked "On-chain data powered by GeckoTerminal" credit next to the data and in the footer; no endorsement is claimed. The official logo is not installed yet, honestly: CoinGecko's attribution guide forbids using its sample images and points to the Brand Kit, and the Brand Kit file downloads returned HTTP 403 when checked on 2026-12-13, so no verified official asset could be obtained and no substitute logo was made.
