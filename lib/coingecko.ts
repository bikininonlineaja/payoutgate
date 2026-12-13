/** Defensive CoinGecko onchain parsers + the live toolset.
 *  Unknown shapes fail closed. The API key is a server-side header only:
 *  never in a URL, a result, a trace, or a log. Pagination cursor values
 *  are handed from one tool call to the next and never copied into output.
 *  Upstream 429 is thrown immediately and never retried. */
import type { Policy, PoolMeta, Toolset, TradePage } from "./engine";

export const isSolanaAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

export class UpstreamError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj | null => x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : null;
const str = (x: unknown): string | null => typeof x === "string" && x.length > 0 ? x : null;

export function parsePool(json: unknown): PoolMeta | null {
  const root = obj(json), data = obj(root?.data), a = obj(data?.attributes);
  if (!root || !data || !a) return null;
  const address = str(a.address), name = str(a.name), created = str(a.pool_created_at);
  if (!address || !name || !created || !isSolanaAddress(address)) return null;
  const byId = new Map<string, Obj>();
  for (const i of Array.isArray(root.included) ? root.included : []) {
    const it = obj(i); if (it && typeof it.id === "string") byId.set(it.id, it);
  }
  const rel = obj(data.relationships);
  const side = (k: string) => {
    const id = str(obj(obj(rel?.[k])?.data)?.id);
    const at = id ? obj(byId.get(id)?.attributes) : null;
    const addr = str(at?.address), sym = str(at?.symbol);
    return addr && sym && isSolanaAddress(addr)
      ? { address: addr, name: str(at?.name) ?? sym, symbol: sym, coingeckoCoinId: str(at?.coingecko_coin_id) }
      : null;
  };
  const base = side("base_token"), quote = side("quote_token");
  if (!base || !quote) return null;
  const dexId = str(obj(obj(rel?.dex)?.data)?.id);
  return { address, name, poolCreatedAt: created, base, quote,
    dex: (dexId && str(obj(byId.get(dexId)?.attributes)?.name)) || "Unknown DEX" };
}

export function parseOhlcv(json: unknown): number[][] {
  const list = obj(obj(obj(json)?.data)?.attributes)?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  // One malformed candle fails the whole response closed (engine: MANUAL),
  // rather than silently dropping a day the verdict might depend on.
  const ok = (c: unknown): c is number[] => Array.isArray(c) && c.length >= 6
    && c.every((n) => typeof n === "number" && Number.isFinite(n))
    && Number.isInteger(c[0]) && c[5] >= 0;
  return list.every(ok) ? list : [];
}

export function parseTradesPage(json: unknown, page: number): TradePage | null {
  const root = obj(json);
  if (!root || !Array.isArray(root.data) || !obj(root.meta) || !("next_cursor" in obj(root.meta)!)) return null;
  const rows = [];
  for (const item of root.data) {
    const a = obj(obj(item)?.attributes);
    const t = str(a?.block_timestamp), from = str(a?.tx_from_address), id = str(a?.tx_hash);
    const raw = a?.volume_in_usd;
    const usdN = typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : raw;
    // Fail closed: a missing anomalous flag is unknown, not "clean".
    if (!t || !id || !Number.isFinite(Date.parse(t)) || !from || !isSolanaAddress(from)
      || typeof usdN !== "number" || !Number.isFinite(usdN) || usdN < 0
      || typeof a?.is_anomalous !== "boolean") return null;
    rows.push({ t, from, usd: usdN, anomalous: a.is_anomalous, id });
  }
  const cursor = obj(root.meta)?.next_cursor;
  if (cursor !== null && !(typeof cursor === "string" && cursor.length > 0)) return null;
  return { page, rowCount: rows.length, rows,
    cursorOpen: typeof cursor === "string" && cursor.length > 0,
    nextCursor: typeof cursor === "string" && cursor.length > 0 ? cursor : null };
}

const HOST = "https://pro-api.coingecko.com/api/v3/onchain/networks/solana";
type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** Live tools for one registered pool. fetchFn is injectable for tests. */
export function liveTools(poolAddress: string, policy: Policy, key: string, fetchFn: FetchFn = fetch,
  startedAt = Date.now()): Toolset {
  // A batch shift passes one startedAt, so the whole queue shares one time budget.
  async function cg(path: string, what: string, allow404 = false) {
    // Whole-run deadline well inside the route's 60s, so a slow 25-page
    // tape ends in a clean 502, never a platform timeout mid-decision.
    const left = 45_000 - (Date.now() - startedAt);
    if (left <= 0) throw new UpstreamError(502, "The live run ran out of its time budget. No decision was guessed.");
    const res = await fetchFn(`${HOST}${path}`, {
      headers: { "x-cg-pro-api-key": key, accept: "application/json" },
      signal: AbortSignal.timeout(Math.min(15_000, left)), cache: "no-store", redirect: "error",
    });
    if (res.status === 429) throw new UpstreamError(429, "CoinGecko is rate-limiting this deployment. The run stopped at once; nothing was retried.");
    if (res.status === 404 && !allow404) throw new UpstreamError(404, `CoinGecko has no ${what} for that pool.`);
    if (res.status !== 200 && !(allow404 && res.status === 404)) throw new UpstreamError(502, `CoinGecko did not answer the ${what} (HTTP ${res.status}).`);
    const json = await res.json().catch(() => null);
    return { json, provenance: { fetchedAt: new Date().toISOString(),
      endpoint: `GET /api/v3/onchain/networks/solana${path.replace(/&cursor=[^&]*/, "&cursor=<omitted>")}`,
      httpStatus: res.status } };
  }
  return {
    async pool() {
      const { json, provenance } = await cg(`/pools/${poolAddress}?include=base_token,quote_token,dex`, "pool");
      const p = parsePool(json);
      if (!p) throw new UpstreamError(502, "CoinGecko returned a pool shape PayoutGate does not recognise, so nothing was guessed.");
      return { ...p, provenance };
    },
    async ohlcv() {
      // Enough daily candles to reach the period, bounded.
      const daysBack = Math.min(1000, Math.max(40, Math.ceil((Date.now() / 1000 - policy.periodStartTs) / 86400) + 5));
      const { json, provenance } = await cg(
        // A tiny pool can 404 here; that is MANUAL (no candles), not zero volume.
        `/pools/${poolAddress}/ohlcv/day?aggregate=1&limit=${daysBack}&currency=usd&include_empty_intervals=true`, "daily OHLCV", true);
      return { candles: parseOhlcv(json), provenance };
    },
    async tradesPage(page, cursor) {
      const q = `/pools/${poolAddress}/trades/range?from=${policy.periodStartTs}&to=${policy.periodEndTs}&per_page=${policy.perPage}&include_anomalous=true`
        + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const { json, provenance } = await cg(q, "trade tape", true);
      if (provenance.httpStatus === 404) return { page, rowCount: 0, rows: [], cursorOpen: false, nextCursor: null, provenance };
      const p = parseTradesPage(json, page);
      if (!p) throw new UpstreamError(502, "CoinGecko returned a trade page PayoutGate could not parse completely, so no trade was dropped silently.");
      return { ...p, provenance };
    },
  };
}
