import { isSolanaAddress } from "./coingecko";
import type { Claim, Policy } from "./engine";

/** Strict live-claim intake. Returns an error string, never a guess. */
export function parseIntake(body: unknown, nowMs = Date.now()):
  | { error: string } | { claim: Claim; policy: Policy } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
  const num = (v: unknown) => typeof v === "number" ? v
    : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  const n = (k: string) => num(b[k]);
  const mint = s("mint"), pool = s("pool");
  if (!isSolanaAddress(mint)) return { error: "Mint must be a Solana base58 address (32–44 characters)." };
  if (!isSolanaAddress(pool)) return { error: "Registered pool must be a Solana base58 address (32–44 characters)." };
  const day = (k: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s(k))) return NaN;
    const ms = Date.parse(`${s(k)}T00:00:00Z`);
    // Date.parse rolls 2026-02-31 into March; a policy date must exist.
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s(k) ? ms : NaN;
  };
  const start = day("start"), endDay = day("end");
  if (!Number.isFinite(start) || !Number.isFinite(endDay)) return { error: "Period needs UTC start and end dates (YYYY-MM-DD)." };
  const days = Math.round((endDay - start) / 86400000) + 1;
  if (days < 1 || days > 30) return { error: "Period must be 1–30 days (the trades/range window limit)." };
  if (endDay + 86400000 > nowMs) return { error: "Period must be fully closed: the end day has to be over in UTC." };
  if (start < nowMs - 900 * 86400000) return { error: "Period starts too far back for one daily-OHLCV request." };
  const tiersRaw = Array.isArray(b.tiersUsd) ? b.tiersUsd.map(num) : [n("tierUsd")];
  const tiers = [...new Set(tiersRaw)].sort((a, c) => a - c);
  if (!tiers.length || tiers.length > 10 || tiers.some((t) => !Number.isFinite(t) || t < 100 || t > 100_000_000))
    return { error: "Declare 1–10 volume tiers between $100 and $100,000,000." };
  const cap = n("capPctOfTier"), active = n("minActiveDays"), budget = n("pageBudget");
  const activeMin = b.activeDayMinUsd === undefined ? 500 : n("activeDayMinUsd");
  const age = b.minPoolAgeDays === undefined ? 7 : n("minPoolAgeDays");
  if (!Number.isFinite(cap) || cap <= 0 || cap > 100) return { error: "Cap must be a percent of tier above 0 and at most 100." };
  if (!Number.isInteger(active) || active < 1 || active > days) return { error: `Minimum active days must be 1–${days}.` };
  if (!Number.isInteger(budget) || budget < 1 || budget > 25) return { error: "Trade-page budget must be 1–25 pages." };
  if (!Number.isFinite(activeMin) || activeMin < 0 || activeMin > 1_000_000) return { error: "Active-day minimum is out of range." };
  if (!Number.isInteger(age) || age < 0 || age > 365) return { error: "Minimum pool age must be 0–365 days." };
  const clean = (k: string) => s(k).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 80);
  const label = clean("label") || "Live claim";
  return {
    claim: { id: "live", label, program: clean("program") || "Operator-declared program", mint, poolAddress: pool },
    policy: { periodStartTs: start / 1000, periodEndTs: (endDay + 86400000) / 1000 - 1,
      tiersUsd: tiers, capPctOfTier: cap, activeDayMinUsd: activeMin,
      minActiveDays: active, minPoolAgeDays: age, pageBudget: budget, perPage: 300 },
  };
}

/** A live queue for POST /api/agent/run: { claims: [claim, ...] }.
 *  Bounded at three claims so one shared time budget stays honest inside
 *  the route limit; every claim is validated before any data is fetched. */
export function parseShiftIntake(body: unknown, nowMs = Date.now()):
  | { error: string } | { items: { claim: Claim; policy: Policy }[] } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (!Array.isArray(b.claims) || b.claims.length < 1 || b.claims.length > 3)
    return { error: "A live shift needs 1–3 claims in a claims array." };
  const items: { claim: Claim; policy: Policy }[] = [];
  for (const [i, raw] of b.claims.entries()) {
    const parsed = parseIntake(raw, nowMs);
    if ("error" in parsed) return { error: `Claim ${i + 1}: ${parsed.error}` };
    parsed.claim.id = `live-${i + 1}`;
    if (parsed.claim.label === "Live claim") parsed.claim.label = `Live claim ${i + 1}`;
    items.push(parsed);
  }
  return { items };
}
