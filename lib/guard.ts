/** In-memory, per-instance speed bump for the live route. Honest scope:
 *  serverless instances do not share this state and it resets on cold
 *  start, so it blunts casual hammering of the CoinGecko quota; it is not
 *  a global rate limit or a security boundary. Client keys are hashes. */
export class RunGuard {
  private hits = new Map<string, number[]>();
  constructor(private max = 12, private windowMs = 10 * 60_000) {}
  check(key: string | null, now = Date.now()): { allowed: boolean; retryAfterSeconds?: number } {
    key ??= "unknown-client"; // no client address shares one bucket, never unlimited
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000)) };
    }
    recent.push(now); this.hits.delete(key); this.hits.set(key, recent);
    while (this.hits.size > 1000) { const k = this.hits.keys().next().value; if (!k) break; this.hits.delete(k); }
    return { allowed: true };
  }
}
