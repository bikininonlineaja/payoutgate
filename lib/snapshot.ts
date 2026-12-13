import meta from "@/data/snapshot.json";
import raycat from "@/data/raycat.json";
import tokabu from "@/data/tokabu.json";
import job from "@/data/job.json";
import { DEMO_POLICY, type Claim, type PoolMeta, type Toolset, type TradePage, type Provenance } from "./engine";

/** Stored trade rows are compact tuples [timestamp, addressIndex, usd, anomalous]
 *  against the claim address dictionary — same rows, smaller bundle. */
type RawPage = Omit<TradePage, "rows"> & { rows?: [string, number, number, number][] };
interface SnapClaim {
  id: string; label: string; program: string; mint: string; pool: PoolMeta;
  ohlcv: { candles: number[][]; provenance: Provenance }; tradePages: RawPage[]; addresses: string[];
}
export const SNAPSHOT = meta as { capturedAt: string; source: string };
const CLAIMS = [raycat, tokabu, job] as unknown as SnapClaim[];
export const DEMO_NOTE =
  "Demo scenario with real tokens, real pools treated as registered in a demo program, and real CoinGecko data — not a real grant, and nobody applied for anything. The three cases were selected after screening daily OHLCV for pools near a ladder rung, so this is a labelled demo queue, not a random sample.";

export function demoQueue(): { claim: Claim; policy: typeof DEMO_POLICY; tools: Toolset }[] {
  return CLAIMS.map((c) => ({
    claim: { id: c.id, label: c.label, program: c.program, mint: c.mint, poolAddress: c.pool.address },
    policy: DEMO_POLICY,
    tools: {
      pool: async () => c.pool,
      ohlcv: async () => c.ohlcv,
      tradesPage: async (page: number): Promise<TradePage> => {
        const p = c.tradePages[page - 1];
        if (!p) throw new Error(`Snapshot has no page ${page} for ${c.id}`);
        return { ...p, replay: true, rows: p.rows?.map(([t, from, usd, a]) => ({ t, from: c.addresses[from], usd, anomalous: a === 1 })) };
      },
    },
  }));
}
