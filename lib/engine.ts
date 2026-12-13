/**
 * PayoutGate deterministic agent engine.
 *
 * There is deliberately no LLM in this loop. A payout decision must be
 * reproducible from the same policy and the same data, so the planner is
 * plain code: freeze the policy, verify the registered pool, read daily
 * OHLCV, stop early when raw volume fails, otherwise drill paginated trades
 * inside a declared tool budget, self-check the two endpoints against each
 * other, and end in PAY, HOLD, or MANUAL. Every number below is computed
 * here from tool output; no verdict is stored in the snapshot.
 *
 * Scope, honestly: one pool registered in a program, never a token total
 * across all pools. Concentration is observed concentration only — this
 * code never labels anyone wash trading, fake, or a scam.
 */

export interface Policy {
  /** UTC period start, seconds, at a day boundary. */
  periodStartTs: number;
  /** UTC period end, seconds, inclusive (23:59:59 of the last day). */
  periodEndTs: number;
  /**
   * Volume tiers in USD, ascending. The claimed tier is the HIGHEST tier
   * raw OHLCV volume reaches — a ladder frozen before data is read, not a
   * bespoke target picked per claim. A live claim may declare a single
   * tier, which is just a ladder of one.
   */
  tiersUsd: number[];
  /** Per tx_from_address contribution cap, percent of the claimed tier. */
  capPctOfTier: number;
  /** A day counts as active at or above this daily OHLCV volume. */
  activeDayMinUsd: number;
  minActiveDays: number;
  /**
   * Pool must have been created at or before periodStart minus this many
   * days. Demo: 7 days before 2026-12-06T00:00:00Z is exactly the frozen
   * gate cutoff 2026-11-29T00:00:00Z, inclusive.
   */
  minPoolAgeDays: number;
  /** Trade-page tool budget. A cost/latency choice, declared up front. */
  pageBudget: number;
  perPage: number;
}

/** The gate policy, frozen 2026-12-13 before any gate API call. */
export const DEMO_POLICY: Policy = {
  periodStartTs: Date.UTC(2026, 11, 6) / 1000,
  periodEndTs: Date.UTC(2026, 11, 12, 23, 59, 59) / 1000,
  tiersUsd: [25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_500_000],
  capPctOfTier: 5,
  activeDayMinUsd: 500,
  minActiveDays: 5,
  minPoolAgeDays: 7,
  pageBudget: 15,
  perPage: 300,
};

export interface Provenance { fetchedAt: string; endpoint: string; httpStatus: number }
export interface TokenSide { address: string; name: string; symbol: string; coingeckoCoinId: string | null }
export interface PoolMeta {
  address: string; name: string; dex: string; poolCreatedAt: string;
  base: TokenSide; quote: TokenSide; provenance?: Provenance;
}
export interface Trade { t: string; from: string; usd: number; anomalous: boolean; /** Live tx_hash, used only to spot a repeated page; never copied into a result. */ id?: string }
export interface TradePage {
  page: number; rowCount: number; cursorOpen: boolean;
  /** Live only: handed to the next tool call, never copied into a result. */
  nextCursor?: string | null;
  rows?: Trade[];
  /** Snapshot pagination evidence (JOB): page summaries, no stored rows. */
  evidenceOnly?: boolean;
  /** Stored snapshot page: order is recorded, cursor values were never stored. */
  replay?: boolean; rawUsd?: number; anomalousCount?: number;
  anomalousUsd?: number; coveredFrom?: string; coveredTo?: string;
  provenance?: Provenance;
}
export interface Claim { id: string; label: string; program: string; mint: string; poolAddress: string }

export interface Toolset {
  pool(): Promise<PoolMeta | null>;
  ohlcv(): Promise<{ candles: number[][]; provenance?: Provenance }>;
  tradesPage(page: number, cursor: string | null): Promise<TradePage>;
}

export interface TraceEvent { n: number; tool: string; detail: string; tone: "info" | "pass" | "stop" | "warn" }
export type Decision = "PAY" | "HOLD" | "MANUAL";

export interface AddressLine { address: string; usd: number; trades: number; sharePct: number; cappedUsd: number; removedUsd: number }
export interface ClaimResult {
  claim: Claim; decision: Decision; reason: string;
  policy: Policy; policyHash: string; pool: PoolMeta | null;
  daily: { date: string; volumeUsd: number; active: boolean }[];
  ohlcvUsd: number | null; activeDays: number | null; tierUsd: number | null;
  drilled: boolean; pagesRead: number; tradesSeen: number; paginationClosed: boolean | null;
  tradesRawUsd: number | null; partialRawUsd: number | null;
  anomalousCount: number | null; anomalousUsd: number | null;
  capUsd: number | null; capRemovedUsd: number | null; addressesCapped: number | null;
  addressCount: number | null; eligibleUsd: number | null;
  topAddresses: AddressLine[];
  selfCheck: { diffUsd: number; diffPct: number } | null;
  coveredFrom: string | null; coveredTo: string | null;
  capSensitivity: { capPct: number; eligibleUsd: number }[];
  provenance: Provenance[]; trace: TraceEvent[];
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
export const usd = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const isoDay = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);

/** Canonical JSON (sorted keys) so the policy hash is stable everywhere. */
export function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(",")}]`;
  if (x && typeof x === "object")
    return `{${Object.keys(x as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((x as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(x);
}

export async function policyHash(policy: Policy): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(policy));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Highest ladder tier raw volume reaches, or null below the first rung. */
export function claimedTier(rawUsd: number, tiersUsd: number[]): number | null {
  const hit = [...tiersUsd].sort((a, b) => a - b).filter((t) => rawUsd >= t);
  return hit.length ? hit[hit.length - 1] : null;
}

/** Eligible volume: anomalous rows out, then each tx_from_address capped. */
export function eligible(rows: Trade[], capUsd: number) {
  const clean = rows.filter((r) => !r.anomalous);
  const by = new Map<string, { usd: number; trades: number }>();
  for (const r of clean) {
    const a = by.get(r.from) ?? { usd: 0, trades: 0 };
    a.usd += r.usd; a.trades += 1; by.set(r.from, a);
  }
  const cleanUsd = clean.reduce((s, r) => s + r.usd, 0);
  let eligibleUsd = 0, capRemovedUsd = 0, addressesCapped = 0;
  const lines: AddressLine[] = [];
  for (const [address, a] of by) {
    const capped = Math.min(a.usd, capUsd);
    if (a.usd > capUsd) addressesCapped += 1;
    eligibleUsd += capped; capRemovedUsd += a.usd - capped;
    lines.push({ address, usd: round2(a.usd), trades: a.trades,
      sharePct: cleanUsd ? round2((a.usd / cleanUsd) * 100) : 0,
      cappedUsd: round2(capped), removedUsd: round2(a.usd - capped) });
  }
  lines.sort((a, b) => b.usd - a.usd);
  return { eligibleUsd: round2(eligibleUsd), capRemovedUsd: round2(capRemovedUsd),
    addressesCapped, addressCount: by.size, lines };
}

function emptyResult(claim: Claim, policy: Policy, hash: string, trace: TraceEvent[]): ClaimResult {
  return {
    claim, decision: "MANUAL", reason: "", policy, policyHash: hash, pool: null,
    daily: [], ohlcvUsd: null, activeDays: null, tierUsd: null, drilled: false,
    pagesRead: 0, tradesSeen: 0, paginationClosed: null, tradesRawUsd: null,
    partialRawUsd: null, anomalousCount: null, anomalousUsd: null, capUsd: null,
    capRemovedUsd: null, addressesCapped: null, addressCount: null, eligibleUsd: null,
    topAddresses: [], selfCheck: null, coveredFrom: null, coveredTo: null,
    capSensitivity: [], provenance: [], trace,
  };
}

export async function runClaim(
  claim: Claim, policy: Policy, tools: Toolset,
  onTrace?: (e: TraceEvent) => void | Promise<void>,
): Promise<ClaimResult> {
  const trace: TraceEvent[] = [];
  const say = async (tool: string, detail: string, tone: TraceEvent["tone"] = "info") => {
    const e = { n: trace.length + 1, tool, detail, tone };
    trace.push(e); await onTrace?.(e);
  };
  const hash = await policyHash(policy);
  const r = emptyResult(claim, policy, hash, trace);
  const finish = async (d: Decision, reason: string) => {
    r.decision = d; r.reason = reason;
    await say("decide", `${d} — ${reason}`, d === "PAY" ? "pass" : d === "HOLD" ? "stop" : "warn");
    return r;
  };

  await say("freeze_policy",
    `Policy frozen before any data is read: ${isoDay(policy.periodStartTs)} to ${isoDay(policy.periodEndTs)} UTC, tier ladder ${policy.tiersUsd.map((t) => usd(t)).join(" / ")} (claimed tier = highest rung raw volume reaches), ${policy.capPctOfTier}% cap per tx_from_address, ≥${policy.minActiveDays} active days at ≥${usd(policy.activeDayMinUsd)}, pool created at or before ${new Date((policy.periodStartTs - policy.minPoolAgeDays * 86400) * 1000).toISOString()}, trade budget ${policy.pageBudget} pages × ${policy.perPage}. SHA-256 ${hash.slice(0, 16)}…`);

  const pool = await tools.pool();
  if (!pool) return finish("MANUAL", "The registered pool could not be verified, so nothing was guessed.");
  r.pool = pool; if (pool.provenance) r.provenance.push(pool.provenance);
  if (pool.address !== claim.poolAddress)
    return finish("MANUAL", "The pool returned by the data source is not the registered pool in the claim, so nothing was guessed.");
  if (pool.base.address !== claim.mint && pool.quote.address !== claim.mint)
    return finish("MANUAL", `Mint ${claim.mint} is neither side of pool ${pool.name}; the claim does not match its registered pool.`);
  const cutoffMs = (policy.periodStartTs - policy.minPoolAgeDays * 86400) * 1000;
  const createdMs = Date.parse(pool.poolCreatedAt);
  if (!Number.isFinite(createdMs))
    return finish("MANUAL", "Pool creation time is missing, so pool age cannot be checked.");
  await say("verify_pool",
    `${pool.name} on ${pool.dex}; mint is the ${pool.base.address === claim.mint ? "base" : "quote"} token; pool created ${pool.poolCreatedAt}.`, "pass");
  if (createdMs > cutoffMs)
    return finish("HOLD", `Pool was created ${pool.poolCreatedAt}, after the frozen cutoff ${new Date(cutoffMs).toISOString()}. No trades were drilled.`);

  const { candles, provenance } = await tools.ohlcv();
  if (provenance) r.provenance.push(provenance);
  const days: number[] = [];
  for (let t = policy.periodStartTs; t <= policy.periodEndTs; t += 86400) days.push(t);
  const inPeriod = candles.filter((c) => c.length >= 6 && days.includes(c[0]));
  const byTs = new Map(inPeriod.map((c) => [c[0], c[5]]));
  if (inPeriod.length !== byTs.size || days.some((d) => !byTs.has(d) || !Number.isFinite(byTs.get(d)) || byTs.get(d)! < 0))
    return finish("MANUAL", "Daily OHLCV does not cover every day of the period. Missing candles are never filled with zeros.");
  r.daily = days.map((d) => ({ date: isoDay(d), volumeUsd: round2(byTs.get(d)!), active: byTs.get(d)! >= policy.activeDayMinUsd }));
  r.ohlcvUsd = round2(days.reduce((s, d) => s + byTs.get(d)!, 0));
  r.activeDays = r.daily.filter((d) => d.active).length;
  r.tierUsd = claimedTier(r.ohlcvUsd, policy.tiersUsd);
  await say("ohlcv_day",
    `Raw OHLCV ${usd(r.ohlcvUsd)} over ${days.length} days, ${r.activeDays}/${days.length} active days${r.tierUsd ? `; highest ladder rung reached: ${usd(r.tierUsd)}` : "; below the first ladder rung"}.`,
    r.tierUsd ? "pass" : "stop");
  if (!r.tierUsd)
    return finish("HOLD", `Raw volume ${usd(r.ohlcvUsd)} reaches no tier on the frozen ladder. The agent stops here — no trade drill, no budget spent.`);
  if (r.activeDays < policy.minActiveDays)
    return finish("HOLD", `Only ${r.activeDays} active days against ${policy.minActiveDays} required. No trade drill.`);

  // Raw passed: now, and only now, spend the trade-page budget.
  r.drilled = true;
  const rows: Trade[] = [];
  let cursor: string | null = null, closed = false, evidenceRaw = 0, evAnom = 0, evAnomUsd = 0, evidence = false;
  const seenCursors = new Set<string>(); // loop guard only; cursor values never enter the result
  let previousPageIds: string | null = null;
  for (let p = 1; p <= policy.pageBudget; p++) {
    const page = await tools.tradesPage(p, cursor);
    r.pagesRead = p; r.tradesSeen += page.rowCount;
    if (page.provenance) r.provenance.push(page.provenance);
    if (page.evidenceOnly) {
      evidence = true; evidenceRaw += page.rawUsd ?? 0;
      evAnom += page.anomalousCount ?? 0; evAnomUsd += page.anomalousUsd ?? 0;
      if (page.coveredFrom && (!r.coveredFrom || page.coveredFrom < r.coveredFrom)) r.coveredFrom = page.coveredFrom;
      if (page.coveredTo && (!r.coveredTo || page.coveredTo > r.coveredTo)) r.coveredTo = page.coveredTo;
    } else if (page.rows) rows.push(...page.rows);
    const badRow = (page.rows ?? []).some((x) => {
      const ms = Date.parse(x.t);
      return !x.from || !Number.isFinite(x.usd) || x.usd < 0 || typeof x.anomalous !== "boolean"
        || !Number.isFinite(ms) || ms < policy.periodStartTs * 1000 || ms > policy.periodEndTs * 1000 + 999;
    });
    if (badRow || page.rowCount < 0 || page.rowCount > policy.perPage
      || (!page.evidenceOnly && page.rows?.length !== page.rowCount)
      || (page.evidenceOnly && ![page.rawUsd, page.anomalousCount, page.anomalousUsd].every((n) => Number.isFinite(n) && (n ?? -1) >= 0)))
      return finish("MANUAL", "A trade page did not match the declared period and policy, so no figure was computed from it.");
    if (page.cursorOpen && !page.evidenceOnly && !page.replay) {
      if (!page.nextCursor || seenCursors.has(page.nextCursor))
        return finish("MANUAL", "Pagination stayed open but did not hand over a new cursor, so the tape cannot be trusted as complete.");
      seenCursors.add(page.nextCursor);
    }
    const pageIds = page.rows?.length && page.rows.every((x) => x.id)
      ? page.rows.map((x) => x.id).join(",") : null;
    if (pageIds && pageIds === previousPageIds)
      return finish("MANUAL", "The trade tape returned the same page twice, so it cannot be trusted as complete.");
    if (pageIds) previousPageIds = pageIds;
    await say("trades_range",
      `Page ${p}/${policy.pageBudget}: ${page.rowCount} trades, cursor ${page.cursorOpen ? "still open" : "closed"}.`,
      page.cursorOpen ? "info" : "pass");
    cursor = page.nextCursor ?? null;
    if (!page.cursorOpen) { closed = true; break; }
  }
  r.paginationClosed = closed;
  if (!closed) {
    r.partialRawUsd = round2(evidence ? evidenceRaw : rows.reduce((s, x) => s + x.usd, 0));
    r.anomalousCount = evidence ? evAnom : rows.filter((x) => x.anomalous).length;
    r.anomalousUsd = round2(evidence ? evAnomUsd : rows.filter((x) => x.anomalous).reduce((s, x) => s + x.usd, 0));
    if (!evidence && rows.length) {
      const ts = rows.map((x) => x.t).sort(); r.coveredFrom = ts[0]; r.coveredTo = ts[ts.length - 1];
    }
    return finish("MANUAL",
      `Pagination was still open after the declared budget of ${policy.pageBudget} pages (${r.tradesSeen.toLocaleString("en-US")} trades seen${r.coveredFrom ? `, covering only ${r.coveredFrom} to ${r.coveredTo}` : ""}). No eligible figure is invented from a partial tape; a human can raise the budget.`);
  }
  if (evidence || rows.length === 0)
    return finish("MANUAL", "The trade tape closed with no usable rows. An empty response is not proof that no trades happened.");

  r.tradesRawUsd = round2(rows.reduce((s, x) => s + x.usd, 0));
  const anom = rows.filter((x) => x.anomalous);
  r.anomalousCount = anom.length; r.anomalousUsd = round2(anom.reduce((s, x) => s + x.usd, 0));
  const ts = rows.map((x) => x.t).sort(); r.coveredFrom = ts[0]; r.coveredTo = ts[ts.length - 1];
  r.selfCheck = { diffUsd: round2(r.tradesRawUsd - r.ohlcvUsd),
    diffPct: r.ohlcvUsd ? round2(((r.tradesRawUsd - r.ohlcvUsd) / r.ohlcvUsd) * 100) : 0 };
  await say("self_check",
    `Trades raw ${usd(r.tradesRawUsd)} vs OHLCV ${usd(r.ohlcvUsd)}: difference ${usd(r.selfCheck.diffUsd)} (${r.selfCheck.diffPct}%). Shown, not hidden; the decision uses the trade tape.`,
    Math.abs(r.selfCheck.diffPct) > 5 ? "warn" : "pass");

  r.capUsd = round2((r.tierUsd * policy.capPctOfTier) / 100);
  const e = eligible(rows, r.capUsd);
  r.eligibleUsd = e.eligibleUsd; r.capRemovedUsd = e.capRemovedUsd;
  r.addressesCapped = e.addressesCapped; r.addressCount = e.addressCount;
  r.topAddresses = e.lines.slice(0, 8);
  // Post-decision exploration only; it cannot change the frozen verdict.
  r.capSensitivity = [2, 5, 10, 20].map((capPct) => ({
    capPct, eligibleUsd: eligible(rows, round2((r.tierUsd! * capPct) / 100)).eligibleUsd }));
  await say("eligible",
    `${r.anomalousCount} anomalous trades (${usd(r.anomalousUsd)}) excluded; ${e.addressCount} tx_from_address values, ${e.addressesCapped} above the ${usd(r.capUsd)} cap, ${usd(e.capRemovedUsd)} capped away. Eligible ${usd(e.eligibleUsd)} against the ${usd(r.tierUsd)} tier. Concentration is observed concentration, not proof of wrongdoing.`);
  return e.eligibleUsd >= r.tierUsd
    ? finish("PAY", `Eligible volume ${usd(e.eligibleUsd)} still meets the ${usd(r.tierUsd)} tier after the frozen policy. PayoutGate recommends paying; it moves no money itself.`)
    : finish("HOLD", `Raw volume reached the ${usd(r.tierUsd)} tier, but eligible volume is ${usd(e.eligibleUsd)} after the frozen policy.`);
}

/** Run a queue in order. The operator starts the shift; from there the
 *  agent works claim by claim with no further input until the queue ends.
 *  One claim's tool failure escalates that claim to MANUAL and the queue
 *  continues — except an upstream rate limit (429), which stops the whole
 *  shift at once and is never retried. Error text is never copied into a
 *  result, so a cursor or key cannot leak through a failure message. */
export async function runShift(
  items: { claim: Claim; policy: Policy; tools: Toolset }[],
  onTrace?: (claimId: string, e: TraceEvent) => void | Promise<void>,
  onResult?: (r: ClaimResult) => void | Promise<void>,
): Promise<ClaimResult[]> {
  const out: ClaimResult[] = [];
  for (const it of items) {
    const collected: TraceEvent[] = [];
    try {
      const r = await runClaim(it.claim, it.policy, it.tools, async (e) => {
        collected.push(e); await onTrace?.(it.claim.id, e);
      });
      out.push(r); await onResult?.(r);
    } catch (e) {
      const status = (e as { status?: unknown })?.status;
      if (status === 429) throw e;
      const r = emptyResult(it.claim, it.policy, await policyHash(it.policy), collected);
      r.reason = `A data tool failed for this claim${typeof status === "number" ? ` (HTTP ${status})` : ""}, so it was escalated instead of guessed. The rest of the queue still ran.`;
      const event: TraceEvent = { n: collected.length + 1, tool: "decide", detail: `MANUAL — ${r.reason}`, tone: "warn" };
      collected.push(event); await onTrace?.(it.claim.id, event);
      out.push(r); await onResult?.(r);
    }
  }
  return out;
}
