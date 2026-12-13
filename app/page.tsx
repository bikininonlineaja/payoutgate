"use client";
import { useMemo, useRef, useState } from "react";
import { DEMO_POLICY, runShift, usd, type ClaimResult, type TraceEvent } from "@/lib/engine";
import { DEMO_NOTE, SNAPSHOT, demoQueue } from "@/lib/snapshot";
import { LIMITS, evidenceJson, evidenceMarkdown, nextAction, shiftJson, shiftMarkdown } from "@/lib/evidence";

const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-4)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Home() {
  const queue = useMemo(demoQueue, []);
  const [results, setResults] = useState<Record<string, ClaimResult>>({});
  const [traces, setTraces] = useState<Record<string, TraceEvent[]>>({});
  const [running, setRunning] = useState<string | null>(null);
  const [selected, setSelected] = useState("raycat");
  const [live, setLive] = useState<ClaimResult | null>(null);
  const [liveErr, setLiveErr] = useState("");
  const [liveBusy, setLiveBusy] = useState(false);
  const traceRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const currentRef = useRef<string | null>(null);
  const [shiftErr, setShiftErr] = useState("");
  const done = Object.keys(results).length === queue.length;

  async function runTheShift() {
    if (running) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById("shift")?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
    setResults({}); setTraces({}); setShiftErr(""); currentRef.current = null;
    try {
      // One call, whole queue: the agent works claim by claim, escalates a
      // claim whose tools fail, and needs no further input until it ends.
      await runShift(queue, async (id, e) => {
        if (currentRef.current !== id) { currentRef.current = id; setRunning(id); setSelected(id); }
        setTraces((p) => ({ ...p, [id]: [...(p[id] ?? []), e] }));
        if (!reduced) await sleep(e.tool === "trades_range" ? 130 : 260); // pacing only; every line is a real engine step
        traceRef.current?.scrollTo({ top: 99999 });
      }, (r) => setResults((p) => ({ ...p, [r.claim.id]: r })));
      setSelected("raycat");
    } catch {
      setShiftErr("The shift stopped on an unexpected error. No decision was guessed; run it again.");
    } finally { setRunning(null); currentRef.current = null; }
  }

  async function runLive(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault(); setLiveErr(""); setLive(null);
    const f = new FormData(ev.currentTarget);
    const tiers = String(f.get("tiersUsd") ?? "").split(",").map((x) => x.trim()).filter(Boolean).map(Number);
    if (!tiers.length || tiers.some((t) => !Number.isFinite(t))) {
      setLiveErr("Tier ladder must be USD amounts separated by commas, for example 25000, 50000, 100000."); return;
    }
    const body: Record<string, unknown> = { mint: f.get("mint"), pool: f.get("pool"),
      start: f.get("start"), end: f.get("end"), tiersUsd: tiers };
    for (const k of ["capPctOfTier", "minActiveDays", "pageBudget", "activeDayMinUsd", "minPoolAgeDays"]) {
      const v = String(f.get(k) ?? "").trim();
      if (v !== "") body[k] = Number(v); // an emptied optional field is omitted, never silently zero
    }
    setLiveBusy(true);
    try {
      const res = await fetch("/api/agent/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) setLiveErr(j.error ?? "The live run failed cleanly; no decision was guessed.");
      else setLive(j.result);
    } catch { setLiveErr("Could not reach the live route. The snapshot shift above still works."); }
    setLiveBusy(false);
  }

  function loadExample() {
    const form = formRef.current; if (!form) return;
    const set = (name: string, value: string) => {
      const el = form.elements.namedItem(name); if (el instanceof HTMLInputElement) el.value = value;
    };
    // The RAYCAT claim from the snapshot shift, so a configured live route
    // can be checked against a known historical period.
    set("mint", "CFNRDaxFcvRwRSNnA5cHrCCr6AHhk9dNkHWpRUjNupFL");
    set("pool", "987VwvJZ5FRjWCY9ZwC2tRUGL8FbMT1aF4pUrT7XjPjD");
    set("start", "2026-12-06"); set("end", "2026-12-12");
    set("tiersUsd", "25000, 50000, 100000, 250000, 500000, 1000000, 2500000");
    set("capPctOfTier", "5"); set("minActiveDays", "5"); set("pageBudget", "15");
    set("activeDayMinUsd", "500"); set("minPoolAgeDays", "7");
    setLiveErr("");
  }

  const r = results[selected];
  return (
    <div className="wrap">
      <header>
        <div className="brand">Payout<span>Gate</span></div>
        <nav aria-label="Sections"><a href="#shift">The shift</a><a href="#live">Live claim</a><a href="#method">Method &amp; limits</a></nav>
      </header>

      <h1>The milestone was &ldquo;hit.&rdquo; Should the program pay?</h1>
      <p className="lede">PayoutGate is a verification agent for grant and liquidity-incentive operators. Freeze the policy, start the shift, and it works the Solana claim queue alone — pool, daily OHLCV, then the trade tape inside a declared budget — ending each claim in <strong>PAY</strong>, <strong>HOLD</strong>, or <strong>MANUAL</strong> with an evidence pack. Raw volume is the easy number to reach and the wrong one to pay on.</p>
      <div className="cta">
        <button className="run" onClick={runTheShift} disabled={!!running}>
          {running ? "Agent working the queue…" : "▶ Run the shift — 3 demo claims on real data, no key needed"}
        </button>
        <span className="muted">On-chain data powered by <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer">GeckoTerminal</a> (CoinGecko API)</span>
      </div>
      <div className="proof" aria-label="What the bundled snapshot proves">
        <span><strong className="HOLD">HOLD</strong> RAYCAT $54,477.59 raw → $42,180.64 eligible</span>
        <span><strong className="PAY">PAY</strong> Tokabu $51,945.74 eligible, same policy</span>
        <span><strong className="MANUAL">MANUAL</strong> JOB tape still open — no figure invented</span>
      </div>
      <p className="muted">Those verdicts are recomputed in your browser from the stored CoinGecko fields when you run the shift, not stored in the data.</p>
      <p className="note"><strong>Honest framing.</strong> {DEMO_NOTE} The 5% per-address cap is program policy declared in advance, not an industry standard. Concentration is not proof of wrongdoing. The 15-page trade budget is a cost/latency choice.</p>
      <ol className="loop" aria-label="How the agent loop works">
        <li><strong>Queue</strong><span>claims wait under one frozen policy</span></li>
        <li><strong>Budget</strong><span>trade pages are spent only if raw passes</span></li>
        <li><strong>Branch</strong><span>early HOLD, drill, or escalate</span></li>
        <li><strong>Abstain</strong><span>MANUAL instead of an invented figure</span></li>
        <li><strong>Evidence</strong><span>trace, hash, endpoints, limits</span></li>
      </ol>

      <section className="policy" aria-label="Frozen policy">
        <div className="state" style={{ color: "#b7d8ae" }}>Frozen before any data is read · hashed into every evidence pack</div>
        <h2>One policy for the whole queue</h2>
        <p>Period <strong>6–12 Dec 2026 UTC</strong> · claimed tier = the highest ladder rung raw OHLCV reaches, never a target picked per claim:</p>
        <div className="ladder">{DEMO_POLICY.tiersUsd.map((t) => <span key={t}>{usd(t)}</span>)}</div>
        <p>≥5 active days at ≥$500 · pool created at or before <code>2026-11-29T00:00:00Z</code> · <code>is_anomalous</code> trades excluded · each <code>tx_from_address</code> counts at most 5% of the claimed tier · trade budget 15 pages × 300 · open pagination means MANUAL, never an invented figure.</p>
        <p>No LLM in the loop, on purpose: a payout decision must be reproducible from the same policy and the same data. The planner is deterministic code, and its trace below is the real engine running, paced so you can read it. It runs when the operator starts it — it is not scheduled and watches nothing between runs.</p>
      </section>

      <section id="shift">
        <h2>The claim queue</h2>
        <p>Three real pools treated as registered in this demo program, same frozen policy. Press the button and the agent takes the queue from there; no further input until it finishes. Snapshot data captured {SNAPSHOT.capturedAt} — it works with no API key, and every verdict is recomputed in your browser from the stored CoinGecko fields (trade rows for RAYCAT and Tokabu, page summaries for JOB), not stored in them.</p>
        <p><button className="run" onClick={runTheShift} disabled={!!running}>
          {running ? `Working the queue — ${queue.find((q) => q.claim.id === running)?.claim.label}…` : done ? "Run the shift again" : "▶ Run the shift"}
        </button></p>
        {shiftErr && <p className="err" role="alert">{shiftErr}</p>}
        {done && <p className="summary" role="status"><strong>Shift finished:</strong> {queue.length} claims decided with no input after the start · {Object.values(results).reduce((s, x) => s + x.pagesRead, 0)} of {queue.length * DEMO_POLICY.pageBudget} budgeted trade pages spent · {Object.values(results).map((x) => x.decision).join(" / ")}. Select a claim for its trace and evidence.</p>}
        {done && <div className="handoff">
          <h3>Operator handoff</h3>
          <ul>{queue.map(({ claim }) => <li key={claim.id}><strong>{claim.label}: {results[claim.id].decision}.</strong> {nextAction(results[claim.id])}</li>)}</ul>
          <p style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button className="btn" onClick={() => download("payoutgate-shift-report.json", JSON.stringify(shiftJson(queue.map((q) => results[q.claim.id]), DEMO_NOTE), null, 2), "application/json")}>Download shift report JSON</button>
            <button className="btn" onClick={() => download("payoutgate-shift-report.md", shiftMarkdown(queue.map((q) => results[q.claim.id]), DEMO_NOTE), "text/markdown")}>Download shift report Markdown</button>
          </p>
        </div>}
        <div className="grid">
          {queue.map(({ claim }) => {
            const x = results[claim.id];
            return (
              <button key={claim.id} className="card" aria-pressed={selected === claim.id} onClick={() => setSelected(claim.id)}>
                <span className="state block">{running === claim.id ? "Checking…" : x ? "Decided" : "Queued"} · demo-registered pool</span>
                <span className="cardTitle">{claim.label}</span>
                <code>{short(claim.poolAddress)}</code>
                {x ? <>
                  <span className="block"><span className={`stamp ${x.decision}`}>{x.decision}</span></span>
                  <span className="block">Raw OHLCV <strong>{x.ohlcvUsd !== null ? usd(x.ohlcvUsd) : "—"}</strong><br />
                  Tier reached <strong>{x.tierUsd !== null ? usd(x.tierUsd) : "none"}</strong><br />
                  Eligible <strong>{x.eligibleUsd !== null ? usd(x.eligibleUsd) : x.paginationClosed === false ? "not claimed — tape still open" : "not computed"}</strong><br />
                  <span className="muted">{x.pagesRead}/{x.policy.pageBudget} trade pages · {x.tradesSeen.toLocaleString("en-US")} trades seen</span></span>
                </> : <span className="block">Awaiting the shift.</span>}
              </button>
            );
          })}
        </div>
      </section>

      {(traces[selected]?.length || r) ? (
        <section aria-label="Agent trace and decision">
          <h2>{queue.find((q) => q.claim.id === selected)?.claim.label} — trace</h2>
          <div className="trace" ref={traceRef} role="log" aria-live="off" aria-label="Agent trace">
            {(traces[selected] ?? r?.trace ?? []).map((t) => (
              <p key={t.n}><span className="t">{String(t.n).padStart(2, "0")} {t.tool}</span>{" "}
                <span className={t.tone}>{t.detail}</span></p>
            ))}
          </div>
          {r && <Decision key={r.claim.id} r={r} note={DEMO_NOTE} />}
        </section>
      ) : null}

      <section id="live">
        <h2>Run a live claim</h2>
        <p>Declare a registered pool and your program&rsquo;s policy. With a server-side CoinGecko key configured, the server fetches onchain data (the key never reaches your browser), stops immediately on a rate limit, and returns the same trace and evidence; without one it says so plainly and the snapshot shift still works. Other software can call the same agent at <code>POST /api/agent/run</code>, one claim or a queue of up to three — a plain HTTP endpoint, documented in the README, not an MCP server.</p>
        <p><strong>Verified live on 2026-12-13:</strong> the RAYCAT example below returned HOLD through this deployment — $54,477.59 raw, 717 trades over three pages, $42,180.64 eligible, matching the snapshot cent for cent. One verified historical claim, not a guarantee for every pool.</p>
        <p><button type="button" className="btn" onClick={loadExample}>Load the RAYCAT example claim</button></p>
        <form onSubmit={runLive} ref={formRef}>
          <label className="wide">Token mint<input name="mint" required autoComplete="off" spellCheck={false} placeholder="Solana base58 mint" /></label>
          <label className="wide">Registered pool<input name="pool" required autoComplete="off" spellCheck={false} placeholder="Solana base58 pool address" /></label>
          <label>Start (UTC)<input name="start" type="date" required /></label>
          <label>End (UTC, closed)<input name="end" type="date" required /></label>
          <label className="wide">Tier ladder (USD, comma-separated — claimed tier is the highest rung raw volume reaches)<input name="tiersUsd" defaultValue="25000, 50000, 100000, 250000, 500000, 1000000, 2500000" required /></label>
          <label>Cap % of tier / address<input name="capPctOfTier" type="number" step="0.5" min="0.5" max="100" defaultValue="5" required /></label>
          <label>Min active days<input name="minActiveDays" type="number" min="1" max="30" defaultValue="5" required /></label>
          <label>Trade-page budget<input name="pageBudget" type="number" min="1" max="25" defaultValue="15" required /></label>
          <label>Active day ≥ USD<input name="activeDayMinUsd" type="number" min="0" defaultValue="500" /></label>
          <label>Pool age ≥ days before start<input name="minPoolAgeDays" type="number" min="0" max="365" defaultValue="7" /></label>
          <div style={{ alignSelf: "end" }}><button className="run" disabled={liveBusy}>{liveBusy ? "Agent working…" : "Verify claim"}</button></div>
        </form>
        {liveErr && <p className="err" role="alert">{liveErr}</p>}
        {live && <>
          <div className="trace" style={{ marginTop: 16 }}>{live.trace.map((t) => (
            <p key={t.n}><span className="t">{String(t.n).padStart(2, "0")} {t.tool}</span> <span className={t.tone}>{t.detail}</span></p>))}</div>
          <Decision r={live} note="Live claim declared by the operator; data fetched server-side from CoinGecko at run time." />
        </>}
      </section>

      <section id="method">
        <h2>Method &amp; limits</h2>
        <div className="cols">
          <div className="card"><h3>The loop</h3><p>Freeze policy + SHA-256 → verify mint ∈ registered pool and pool age → daily OHLCV, raw volume, active days, ladder rung → raw fails: HOLD with no drill → raw passes: paginated <code>trades/range</code> inside the budget → cursor still open: MANUAL with no eligible figure → exclude <code>is_anomalous</code>, cap each <code>tx_from_address</code> → self-check OHLCV vs trades, difference shown → PAY / HOLD / MANUAL + JSON and Markdown evidence. One claim&rsquo;s tool failure escalates that claim and the queue continues; an upstream rate limit stops the whole shift. The shift ends with an operator handoff and a downloadable report.</p></div>
          <div className="card"><h3>Why deterministic</h3><p>Money decisions should be replayable. Anyone with the frozen policy and the stored fields gets the same verdict; the hash proves which policy it was. A language model could draft the operator&rsquo;s email later; it does not get to invent the eligible volume. PayoutGate holds no wallet and moves no money — PAY is a recommendation with receipts.</p></div>
        </div>
        <ul>{LIMITS.map((l) => <li key={l}>{l}</li>)}</ul>
        <p>Cap sensitivity, shown on each decided claim, is post-decision exploration: a 10% cap would flip RAYCAT. That is exactly why the cap must be program policy frozen in advance, not a knob turned after seeing the tape.</p>
      </section>

      <footer>
        <p><strong>PayoutGate</strong> by Bikinin Online — built during the CoinGecko × Superteam Long Tail hackathon. Decisions and eligible-volume figures are PayoutGate calculations, not CoinGecko fields.</p>
        <p>On-chain data powered by <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer">GeckoTerminal</a> (CoinGecko API) · <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">CoinGecko</a></p>
      </footer>
    </div>
  );
}

function Decision({ r, note }: { r: ClaimResult; note: string }) {
  const max = Math.max(r.tradesRawUsd ?? 0, r.ohlcvUsd ?? 0, r.tierUsd ?? 0, 1);
  const bar = (label: string, v: number, minus = false) => (
    <div className={`brow${minus ? " minus" : ""}`} key={label}><span>{label}</span>
      <span className="bar"><i style={{ width: `${Math.min(100, (v / max) * 100)}%` }} /></span>
      <strong>{minus ? "−" : ""}{usd(v)}</strong></div>
  );
  return (
    <div className="card" style={{ marginTop: 14 }}>
      <span className={`stamp ${r.decision}`}>{r.decision}</span>
      <p className="big">{r.eligibleUsd !== null ? `${usd(r.eligibleUsd)} eligible` : r.decision === "MANUAL" ? "No eligible figure claimed" : "Stopped before the drill"}</p>
      <p>{r.reason}</p>
      <p><code>policy sha256 {r.policyHash}</code>{r.pool && <><br />{r.pool.name} · {r.pool.dex} · pool created {r.pool.poolCreatedAt}</>}<br />
        Pool <a href={`https://explorer.solana.com/address/${r.claim.poolAddress}`} target="_blank" rel="noreferrer"><code>{r.claim.poolAddress}</code></a> ·
        Mint <a href={`https://explorer.solana.com/address/${r.claim.mint}`} target="_blank" rel="noreferrer"><code>{r.claim.mint}</code></a> (Solana Explorer)</p>
      {r.ohlcvUsd !== null && <div className="bridge">
        {bar("Raw OHLCV", r.ohlcvUsd)}
        {r.tradesRawUsd !== null && bar(`Trades raw (${r.tradesSeen.toLocaleString("en-US")})`, r.tradesRawUsd)}
        {r.eligibleUsd !== null && !!r.anomalousUsd && bar(`Anomalous excluded (${r.anomalousCount})`, r.anomalousUsd, true)}
        {r.capRemovedUsd !== null && bar(`Above ${r.policy.capPctOfTier}% cap (${r.addressesCapped} addresses)`, r.capRemovedUsd, true)}
        {r.eligibleUsd !== null && bar("Eligible", r.eligibleUsd)}
        {r.tierUsd !== null && bar("Tier reached", r.tierUsd)}
        {r.partialRawUsd !== null && bar(`Partial tape (${r.tradesSeen.toLocaleString("en-US")} trades, open)`, r.partialRawUsd)}
      </div>}
      {r.partialRawUsd !== null && <p><strong>Partial tape only:</strong> {r.pagesRead} pages, {r.tradesSeen.toLocaleString("en-US")} trades{r.coveredFrom ? `, ${r.coveredFrom} to ${r.coveredTo}` : ""}; {r.anomalousCount} anomalous trades seen ({usd(r.anomalousUsd ?? 0)}), nothing excluded or capped because no eligible figure is claimed.</p>}
      {r.eligibleUsd !== null && <p className="muted">Figures are rounded to cents for display; a bridge of rounded parts can differ from the rounded total by a cent. The verdict uses the engine totals in the evidence pack.</p>}
      {r.selfCheck && <p><strong>Self-check:</strong> trades minus OHLCV = {usd(r.selfCheck.diffUsd)} ({r.selfCheck.diffPct}%). Endpoints can differ slightly; the difference is reported, and the decision uses the closed trade tape.</p>}
      {r.daily.length > 0 && <p><strong>Daily OHLCV:</strong> {r.daily.map((d) => `${d.date.slice(5)} ${usd(d.volumeUsd)}${d.active ? "" : " (inactive)"}`).join(" · ")}</p>}
      {r.topAddresses.length > 0 && <>
        <h3>Largest tx_from_address contributions</h3>
        <p>Public senders, truncated here, in full in the evidence pack. No wrongdoing label — a sender is not a person.</p>
        <div style={{ overflowX: "auto" }}><table><thead><tr><th>Address</th><th>Volume</th><th>Trades</th><th>Share of non-anomalous</th><th>Counted</th></tr></thead>
          <tbody>{r.topAddresses.map((a) => <tr key={a.address}><td><code>{short(a.address)}</code></td><td>{usd(a.usd)}</td><td>{a.trades}</td><td>{a.sharePct}%</td><td>{usd(a.cappedUsd)}</td></tr>)}</tbody></table></div>
      </>}
      {r.capSensitivity.length > 0 && <p><strong>Cap sensitivity (post-decision exploration, cannot change the verdict):</strong>{" "}
        {r.capSensitivity.map((s) => `${s.capPct}% → ${usd(s.eligibleUsd)}`).join(" · ")}</p>}
      <p style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button className="btn" onClick={() => download(`payoutgate-${r.claim.id}-evidence.json`, JSON.stringify(evidenceJson(r, note), null, 2), "application/json")}>Download evidence JSON</button>
        <button className="btn" onClick={() => download(`payoutgate-${r.claim.id}-evidence.md`, evidenceMarkdown(r, note), "text/markdown")}>Download evidence Markdown</button>
      </p>
      <details key={r.claim.id}><summary>Provenance ({r.provenance.length} CoinGecko responses)</summary>
        <ul>{r.provenance.map((p, i) => <li key={i}><code>{p.fetchedAt} HTTP {p.httpStatus} {p.endpoint}</code></li>)}</ul></details>
      <p>On-chain data powered by <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer">GeckoTerminal</a> (CoinGecko API).</p>
    </div>
  );
}
