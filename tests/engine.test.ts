import { describe, expect, it, vi } from "vitest";
import { claimedTier, DEMO_POLICY, eligible, policyHash, runClaim, runShift, type PoolMeta, type Toolset, type Trade } from "@/lib/engine";
import { demoQueue, DEMO_NOTE } from "@/lib/snapshot";
import { evidenceJson, evidenceMarkdown, nextAction, shiftJson, shiftMarkdown } from "@/lib/evidence";
import { liveTools, parseOhlcv, parsePool, parseTradesPage, UpstreamError } from "@/lib/coingecko";
import { parseIntake, parseShiftIntake } from "@/lib/intake";
import { RunGuard } from "@/lib/guard";

const MINT = "CFNRDaxFcvRwRSNnA5cHrCCr6AHhk9dNkHWpRUjNupFL";
const POOL = "987VwvJZ5FRjWCY9ZwC2tRUGL8FbMT1aF4pUrT7XjPjD";
const pool = (created = "2026-08-13T12:29:41Z", base = MINT): PoolMeta => ({
  address: POOL, name: "X / SOL", dex: "DEX", poolCreatedAt: created,
  base: { address: base, name: "X", symbol: "X", coingeckoCoinId: null },
  quote: { address: "So11111111111111111111111111111111111111112", name: "SOL", symbol: "SOL", coingeckoCoinId: null },
});
const claim = { id: "t", label: "X", program: "P", mint: MINT, poolAddress: POOL };
const candles = (daily: number) => Array.from({ length: 7 }, (_, i) =>
  [DEMO_POLICY.periodStartTs + i * 86400, 1, 1, 1, 1, daily]);
const tools = (over: Partial<Toolset> = {}): Toolset => ({
  pool: async () => pool(), ohlcv: async () => ({ candles: candles(10000) }),
  tradesPage: async (page) => ({ page, rowCount: 0, cursorOpen: false, rows: [] }), ...over,
});
const row = (from: string, usd: number, anomalous = false): Trade =>
  ({ t: "2026-12-08T00:00:00Z", from, usd, anomalous });

describe("gate cases recomputed from the bundled snapshot", () => {
  it("RAYCAT HOLD, Tokabu PAY, JOB MANUAL with exact figures", async () => {
    const [r, t, j] = await runShift(demoQueue());
    expect([r.decision, r.ohlcvUsd, r.tradesRawUsd, r.eligibleUsd, r.tierUsd, r.tradesSeen, r.activeDays])
      .toEqual(["HOLD", 54477.59, 55245.91, 42180.64, 50000, 717, 7]);
    expect([t.decision, t.ohlcvUsd, t.tradesRawUsd, t.eligibleUsd, t.tierUsd, t.anomalousCount, t.anomalousUsd])
      .toEqual(["PAY", 63419.64, 63446.89, 51945.74, 50000, 105, 27.24]);
    // JOB is on the same frozen ladder: $6.83m raw reaches the $2.5m rung, not $50k.
    expect([j.decision, j.ohlcvUsd, j.tierUsd, j.pagesRead, j.tradesSeen, j.paginationClosed, j.eligibleUsd])
      .toEqual(["MANUAL", 6830945.79, 2500000, 15, 4500, false, null]);
    expect(j.partialRawUsd).toBe(272212.98);
    expect(j.coveredFrom).toBe("2026-12-12T17:54:41Z");
    expect(r.selfCheck).toEqual({ diffUsd: 768.32, diffPct: 1.41 });
    expect(r.capSensitivity.find((s) => s.capPct === 10)?.eligibleUsd).toBe(51676.97);
    expect(r.trace[0].tool).toBe("freeze_policy");
    expect(new Set([r.policyHash, t.policyHash, j.policyHash]).size).toBe(1);
  });
  it("evidence packs carry decision, hash, provenance, limits, no cursor", async () => {
    const [r] = await runShift(demoQueue().slice(0, 1));
    const j = evidenceJson(r, DEMO_NOTE), md = evidenceMarkdown(r, DEMO_NOTE);
    expect(j.eligibleUsd).toBe(42180.64); expect(j.policySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(md).toContain("HOLD"); expect(md).toContain("GeckoTerminal");
    expect(JSON.stringify(j)).not.toContain("REDACTED_NON_NULL");
    expect(md.toLowerCase()).not.toContain("scam");
  });
});

describe("planner branches", () => {
  it("tier ladder: highest rung reached, null below first", () => {
    expect(claimedTier(24999, DEMO_POLICY.tiersUsd)).toBeNull();
    expect(claimedTier(50000, DEMO_POLICY.tiersUsd)).toBe(50000);
    expect(claimedTier(6830945.79, DEMO_POLICY.tiersUsd)).toBe(2500000);
  });
  it("raw failure stops with no drill at all", async () => {
    const drill = vi.fn(async (page: number) => ({ page, rowCount: 0, cursorOpen: false, rows: [] }));
    const r = await runClaim(claim, DEMO_POLICY, tools({ ohlcv: async () => ({ candles: candles(1000) }), tradesPage: drill }));
    expect(r.decision).toBe("HOLD"); expect(r.drilled).toBe(false); expect(drill).not.toHaveBeenCalled();
  });
  it("inactive days hold without drill; missing candle is MANUAL", async () => {
    const drill = vi.fn(async (page: number) => ({ page, rowCount: 0, cursorOpen: false, rows: [] }));
    const c = candles(10000); c[0][5] = 60000; for (let i = 1; i < 7; i++) c[i][5] = 0;
    expect((await runClaim(claim, DEMO_POLICY, tools({ ohlcv: async () => ({ candles: c }), tradesPage: drill }))).decision).toBe("HOLD");
    expect(drill).not.toHaveBeenCalled();
    expect((await runClaim(claim, DEMO_POLICY, tools({ ohlcv: async () => ({ candles: candles(10000).slice(0, 6) }) }))).decision).toBe("MANUAL");
  });
  it("pool age cutoff is exactly 2026-11-29T00:00:00Z inclusive", async () => {
    const ok = await runClaim(claim, DEMO_POLICY, tools({ pool: async () => pool("2026-11-29T00:00:00Z"), ohlcv: async () => ({ candles: candles(100) }) }));
    expect(ok.reason).not.toContain("after the frozen cutoff");
    const late = await runClaim(claim, DEMO_POLICY, tools({ pool: async () => pool("2026-11-29T00:00:01Z") }));
    expect(late.decision).toBe("HOLD"); expect(late.drilled).toBe(false);
  });
  it("invalid pool and mint mismatch are MANUAL", async () => {
    expect((await runClaim(claim, DEMO_POLICY, tools({ pool: async () => null }))).decision).toBe("MANUAL");
    expect((await runClaim(claim, DEMO_POLICY, tools({ pool: async () => pool(undefined, "9Pq7aLAbhDG2tTnS22cm6kuysZVcZpLFE368HWuypump") }))).decision).toBe("MANUAL");
  });
  it("open pagination at budget is MANUAL with no eligible figure", async () => {
    const r = await runClaim(claim, { ...DEMO_POLICY, pageBudget: 2 }, tools({
      tradesPage: async (page) => ({ page, rowCount: 1, cursorOpen: true, nextCursor: `secret-${page}`, rows: [row("a", 999999)] }) }));
    expect([r.decision, r.eligibleUsd, r.pagesRead]).toEqual(["MANUAL", null, 2]);
    expect(JSON.stringify(r)).not.toContain("secret");
  });
  it("empty closed tape is MANUAL, not zero", async () => {
    expect((await runClaim(claim, DEMO_POLICY, tools())).decision).toBe("MANUAL");
  });
  it("anomalous excluded and cap applied per address", () => {
    const e = eligible([row("a", 10000), row("a", 5000), row("b", 1000), row("c", 777, true)], 2500);
    expect([e.eligibleUsd, e.capRemovedUsd, e.addressesCapped, e.addressCount]).toEqual([3500, 12500, 1, 2]);
  });
  it("policy hash is stable and policy-sensitive", async () => {
    expect(await policyHash(DEMO_POLICY)).toBe(await policyHash({ ...DEMO_POLICY }));
    expect(await policyHash(DEMO_POLICY)).not.toBe(await policyHash({ ...DEMO_POLICY, capPctOfTier: 10 }));
  });
});

describe("live parsers, errors, intake, guard", () => {
  const poolJson = { data: { attributes: { address: POOL, name: "X / SOL", pool_created_at: "2026-08-13T12:29:41Z" },
    relationships: { base_token: { data: { id: "b" } }, quote_token: { data: { id: "q" } }, dex: { data: { id: "d" } } } },
    included: [
      { id: "b", attributes: { address: MINT, name: "X", symbol: "X", coingecko_coin_id: null } },
      { id: "q", attributes: { address: "So11111111111111111111111111111111111111112", name: "SOL", symbol: "SOL" } },
      { id: "d", attributes: { name: "DEX" } }] };
  it("parses pool and trade page; bad trade row fails closed", () => {
    expect(parsePool(poolJson)?.base.address).toBe(MINT);
    expect(parsePool({})).toBeNull();
    const page = parseTradesPage({ data: [{ attributes: { block_timestamp: "2026-12-08T00:00:00Z", tx_from_address: MINT, tx_hash: "sig1", volume_in_usd: "12.5", is_anomalous: true } }], meta: { next_cursor: "c" } }, 1);
    expect([page?.cursorOpen, page?.rows?.[0].usd, page?.rows?.[0].anomalous]).toEqual([true, 12.5, true]);
    expect(parseTradesPage({ data: [{ attributes: { block_timestamp: "x" } }] }, 1)).toBeNull();
  });
  it("429 stops immediately, 404 and 500 are clean errors", async () => {
    for (const [status, want] of [[429, 429], [404, 404], [500, 502]] as const) {
      const f = vi.fn(async () => new Response("{}", { status }));
      await expect(liveTools(POOL, DEMO_POLICY, "k", f as never).pool()).rejects.toMatchObject({ status: want });
      expect(f).toHaveBeenCalledTimes(1);
    }
    expect(new UpstreamError(429, "x").status).toBe(429);
  });
  it("live loop pages with cursor and omits it from provenance", async () => {
    const urls: string[] = [];
    const f = async (url: string) => {
      urls.push(url);
      if (url.includes("trades")) {
        const second = url.includes("cursor=");
        return Response.json({ data: [{ attributes: { block_timestamp: "2026-12-08T00:00:00Z", tx_from_address: second ? POOL : MINT, tx_hash: second ? "sig2" : "sig1", volume_in_usd: "10", is_anomalous: false } }],
          meta: { next_cursor: second ? null : "CURSORVALUE" } });
      }
      return Response.json(poolJson);
    };
    const t = liveTools(POOL, DEMO_POLICY, "k", f as never);
    const p1 = await t.tradesPage(1, null), p2 = await t.tradesPage(2, p1.nextCursor ?? null);
    expect(urls[1]).toContain("CURSORVALUE");
    expect(p2.provenance?.endpoint).not.toContain("CURSORVALUE");
    expect(p2.cursorOpen).toBe(false);
  });
  it("intake validation", () => {
    const good = { mint: MINT, pool: POOL, start: "2026-12-06", end: "2026-12-12", tiersUsd: [50000, 25000], capPctOfTier: 5, minActiveDays: 5, pageBudget: 15 };
    const now = Date.UTC(2026, 11, 13);
    const p = parseIntake(good, now);
    expect("policy" in p && p.policy.tiersUsd).toEqual([25000, 50000]);
    for (const bad of [{ ...good, mint: "no" }, { ...good, end: "2026-12-13" }, { ...good, pageBudget: 99 },
      { ...good, capPctOfTier: 0 }, { ...good, start: "2026-10-01" }, { ...good, minActiveDays: 9 }])
      expect(parseIntake(bad, now)).toHaveProperty("error");
  });
  it("guard limits per client and recovers", () => {
    const g = new RunGuard(2, 1000);
    expect(g.check("a", 0).allowed).toBe(true); expect(g.check("a", 1).allowed).toBe(true);
    expect(g.check("a", 2).allowed).toBe(false); expect(g.check("b", 2).allowed).toBe(true);
    expect(g.check(null, 2).allowed).toBe(true); expect(g.check(null, 3).allowed).toBe(true);
    expect(g.check(null, 4).allowed).toBe(false); // unknown clients share one bucket
    expect(g.check("a", 2000).allowed).toBe(true);
  });
  it("parsers fail closed: missing flag, bad cursor, malformed candle", () => {
    const good = { block_timestamp: "2026-12-08T00:00:00Z", tx_from_address: MINT, tx_hash: "sig1", volume_in_usd: "10", is_anomalous: false };
    expect(parseTradesPage({ data: [{ attributes: { ...good, is_anomalous: undefined } }], meta: { next_cursor: null } }, 1)).toBeNull();
    expect(parseTradesPage({ data: [{ attributes: { ...good, volume_in_usd: "-5" } }], meta: { next_cursor: null } }, 1)).toBeNull();
    expect(parseTradesPage({ data: [{ attributes: good }], meta: { next_cursor: 7 } }, 1)).toBeNull();
    expect(parseTradesPage({ data: [{ attributes: good }] }, 1)).toBeNull();
    const o = (l: unknown) => ({ data: { attributes: { ohlcv_list: l } } });
    expect(parseOhlcv(o([[1, 1, 1, 1, 1, 5]]))).toHaveLength(1);
    expect(parseOhlcv(o([[1, 1, 1, 1, 1, 5], [2, 1, 1, 1, 1, "x"]]))).toEqual([]);
    expect(parseOhlcv(o([[1, 1, 1, 1, 1, -5]]))).toEqual([]);
  });
  it("intake rejects impossible dates and non-numeric policy values", () => {
    const good = { mint: MINT, pool: POOL, start: "2026-12-06", end: "2026-12-12", tiersUsd: [50000], capPctOfTier: 5, minActiveDays: 5, pageBudget: 15 };
    const now = Date.UTC(2026, 11, 13);
    for (const bad of [{ ...good, start: "2026-02-31", end: "2026-03-05" }, { ...good, capPctOfTier: true },
      { ...good, tiersUsd: [null] }, { ...good, pageBudget: "15x" }])
      expect(parseIntake(bad, now)).toHaveProperty("error");
  });
  it("OHLCV 404 is MANUAL data, not zero volume or a crash", async () => {
    const f = async (url: string) => url.includes("ohlcv")
      ? new Response("{}", { status: 404 }) : Response.json(poolJson);
    const t = liveTools(POOL, DEMO_POLICY, "k", f as never);
    const r = await runClaim(claim, DEMO_POLICY, t);
    expect(r.decision).toBe("MANUAL"); expect(r.ohlcvUsd).toBeNull();
    expect(r.provenance.some((p) => p.httpStatus === 404)).toBe(true);
  });
});

describe("adversarial engine guards", () => {
  it("returned pool that is not the registered pool is MANUAL", async () => {
    const r = await runClaim(claim, DEMO_POLICY, tools({ pool: async () => ({ ...pool(), address: MINT }) }));
    expect(r.decision).toBe("MANUAL"); expect(r.drilled).toBe(false);
  });
  it("duplicate or negative daily candles are MANUAL", async () => {
    const dup = [...candles(10000), candles(10000)[0]];
    expect((await runClaim(claim, DEMO_POLICY, tools({ ohlcv: async () => ({ candles: dup }) }))).decision).toBe("MANUAL");
    const neg = candles(10000); neg[2][5] = -1;
    expect((await runClaim(claim, DEMO_POLICY, tools({ ohlcv: async () => ({ candles: neg }) }))).decision).toBe("MANUAL");
  });
  it("trade outside the period, looping cursor, and row-count lies are MANUAL", async () => {
    const outside = tools({ tradesPage: async (page) => ({ page, rowCount: 1, cursorOpen: false,
      rows: [{ t: "2026-12-20T00:00:00Z", from: "a", usd: 999999, anomalous: false }] }) });
    expect((await runClaim(claim, DEMO_POLICY, outside)).decision).toBe("MANUAL");
    const loop = tools({ tradesPage: async (page) => ({ page, rowCount: 1, cursorOpen: true, nextCursor: "same", rows: [row("a", 10)] }) });
    const lr = await runClaim(claim, { ...DEMO_POLICY, pageBudget: 5 }, loop);
    expect([lr.decision, lr.eligibleUsd]).toEqual(["MANUAL", null]);
    expect(JSON.stringify(lr)).not.toContain("same");
    const lie = tools({ tradesPage: async (page) => ({ page, rowCount: 300, cursorOpen: false, rows: [row("a", 999999)] }) });
    expect((await runClaim(claim, DEMO_POLICY, lie)).decision).toBe("MANUAL");
  });
});

describe("queue autonomy and handoff", () => {
  it("one claim's tool failure escalates it and the queue continues", async () => {
    const bad = { ...claim, id: "bad", label: "Bad" };
    const ok = { ...claim, id: "ok", label: "Ok" };
    const out = await runShift([
      { claim: bad, policy: DEMO_POLICY, tools: tools({ ohlcv: async () => { throw Object.assign(new Error("cursor-value-that-must-not-leak"), { status: 502 }); } }) },
      { claim: ok, policy: DEMO_POLICY, tools: tools({ ohlcv: async () => ({ candles: candles(100) }) }) },
    ]);
    expect(out.map((r) => r.decision)).toEqual(["MANUAL", "HOLD"]);
    expect(out[0].trace.at(-1)?.tool).toBe("decide");
    expect(JSON.stringify(out)).not.toContain("cursor-value-that-must-not-leak");
  });
  it("a 429 stops the whole shift and is never swallowed", async () => {
    const later = vi.fn(async () => pool());
    await expect(runShift([
      { claim, policy: DEMO_POLICY, tools: tools({ pool: async () => { throw Object.assign(new Error("rate"), { status: 429 }); } }) },
      { claim: { ...claim, id: "later" }, policy: DEMO_POLICY, tools: tools({ pool: later }) },
    ])).rejects.toMatchObject({ status: 429 });
    expect(later).not.toHaveBeenCalled();
  });
  it("a repeated trade page is MANUAL, not double-counted volume", async () => {
    const rows = [{ ...row("a", 999999), id: "sig1" }];
    const r = await runClaim(claim, DEMO_POLICY, tools({
      tradesPage: async (page) => ({ page, rowCount: 1, cursorOpen: page === 1, nextCursor: page === 1 ? "c1" : null, rows }) }));
    expect([r.decision, r.eligibleUsd]).toEqual(["MANUAL", null]);
  });
  it("shift report carries counts, budget, and a next action per claim", async () => {
    const results = await runShift(demoQueue());
    const j = shiftJson(results, DEMO_NOTE), md = shiftMarkdown(results, DEMO_NOTE);
    expect(j.decisions).toEqual({ PAY: 1, HOLD: 1, MANUAL: 1 });
    expect([j.tradePagesSpent, j.tradePagesBudgeted]).toEqual([22, 45]);
    expect(nextAction(results[1])).toContain("may pay");
    expect(nextAction(results[2])).toContain("raise the trade-page budget");
    expect(md).toContain("Operator handoff"); expect(md).toContain("GeckoTerminal");
  });
  it("live shift intake bounds and labels the queue", () => {
    const one = { mint: MINT, pool: POOL, start: "2026-12-06", end: "2026-12-12", tiersUsd: [50000], capPctOfTier: 5, minActiveDays: 5, pageBudget: 15 };
    const now = Date.UTC(2026, 11, 13);
    const p = parseShiftIntake({ claims: [one, one] }, now);
    expect("items" in p && p.items.map((i) => i.claim.id)).toEqual(["live-1", "live-2"]);
    expect(parseShiftIntake({ claims: [one, one, one, one] }, now)).toHaveProperty("error");
    expect(parseShiftIntake({ claims: [one, { ...one, mint: "no" }] }, now)).toMatchObject({ error: expect.stringContaining("Claim 2") });
    expect(parseShiftIntake({}, now)).toHaveProperty("error");
  });
});
