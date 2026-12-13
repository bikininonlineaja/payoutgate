import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { runClaim, runShift } from "@/lib/engine";
import { liveTools, UpstreamError } from "@/lib/coingecko";
import { parseIntake, parseShiftIntake } from "@/lib/intake";
import { evidenceJson, evidenceMarkdown, shiftJson, shiftMarkdown } from "@/lib/evidence";
import { RunGuard } from "@/lib/guard";

/**
 * POST /api/agent/run — the agent as a tool other software can call.
 * One claim: { mint, pool, start, end, tiersUsd[] | tierUsd, capPctOfTier,
 * minActiveDays, pageBudget, activeDayMinUsd?, minPoolAgeDays?, label?,
 * program? }. A queue: { claims: [claim, ...] } with 1–3 claims, worked
 * claim by claim inside one shared time budget; one claim's tool failure
 * escalates that claim to MANUAL and the queue continues. Returns the
 * decision(s), full trace(s), and evidence (JSON + Markdown). This is a
 * plain HTTP endpoint, not an MCP server.
 *
 * The CoinGecko key exists only in this server process. Upstream 429 stops
 * the run immediately. In-memory per-client guard: 12 live claim runs per
 * rolling 10 minutes per instance — a quota speed bump, not a global limit.
 */
export const runtime = "nodejs";
export const maxDuration = 60;
const guard = new RunGuard();

const fail = (status: number, error: string, headers?: Record<string, string>) =>
  NextResponse.json({ error }, { status, headers });

export async function POST(request: Request) {
  // Read the text ourselves: a chunked body carries no content-length.
  const text = await request.text().catch(() => "");
  if (text.length > 16_384) return fail(400, "Claim body is too large.");
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* handled below */ }
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "Send a JSON claim body.");
  const isShift = "claims" in body;
  const shift = isShift ? parseShiftIntake(body) : null;
  if (shift && "error" in shift) return fail(400, shift.error);
  const parsed = shift ? null : parseIntake(body);
  if (parsed && "error" in parsed) return fail(400, parsed.error);
  const key = process.env.COINGECKO_API_KEY;
  if (!key) return fail(503, "Live claims are not configured on this deployment (no server-side COINGECKO_API_KEY). The bundled snapshot shift still works.");
  const raw = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "";
  const client = raw && raw.length <= 64 ? createHash("sha256").update(raw).digest("hex") : null;
  const count = shift && "items" in shift ? shift.items.length : 1;
  for (let i = 0; i < count; i++) {
    const decision = guard.check(client);
    if (!decision.allowed)
      return fail(429, "Too many live runs from this connection in a short window. Try again shortly.",
        { "retry-after": String(decision.retryAfterSeconds) });
  }
  const note = "Live claim declared by the operator; data fetched server-side from CoinGecko at run time.";
  try {
    if (shift && "items" in shift) {
      const startedAt = Date.now();
      const results = await runShift(shift.items.map((it) => ({ ...it,
        tools: liveTools(it.claim.poolAddress, it.policy, key, fetch, startedAt) })));
      return NextResponse.json({ results, report: shiftJson(results, note),
        reportMarkdown: shiftMarkdown(results, note) });
    }
    if (!parsed || "error" in parsed) return fail(400, "Send a JSON claim body.");
    const result = await runClaim(parsed.claim, parsed.policy,
      liveTools(parsed.claim.poolAddress, parsed.policy, key));
    return NextResponse.json({ result, evidence: evidenceJson(result, note), evidenceMarkdown: evidenceMarkdown(result, note) });
  } catch (e) {
    if (e instanceof UpstreamError) return fail(e.status, e.message);
    return fail(502, "The live run timed out or could not reach CoinGecko. No decision was guessed.");
  }
}
