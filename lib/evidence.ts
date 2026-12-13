import { usd, type ClaimResult } from "./engine";

export const LIMITS = [
  "One pool registered in a program, never a token total across all pools.",
  "The per-address cap is program policy declared in advance, not an industry standard and not a finding about anyone.",
  "tx_from_address is a transaction sender, not a unique person: one actor can use many addresses, and aggregators can compress many people into few.",
  "Concentration is observed concentration. It is not proof of wash trading, fraud, or intent.",
  "is_anomalous is CoinGecko's flag, applied as returned; PayoutGate does not know its full definition.",
  "The trade-page budget is a cost/latency choice. MANUAL means the budget ran out, not that the data does not exist.",
  "No wallet, no payment, no trading signal. PAY is a recommendation with evidence attached.",
];

export function evidenceJson(r: ClaimResult, note: string) {
  return {
    product: "PayoutGate", note, claim: r.claim, decision: r.decision, reason: r.reason,
    policy: r.policy, policySha256: r.policyHash, pool: r.pool,
    dailyOhlcv: r.daily, ohlcvUsd: r.ohlcvUsd, activeDays: r.activeDays, tierUsd: r.tierUsd,
    drilled: r.drilled, pagesRead: r.pagesRead, tradesSeen: r.tradesSeen,
    paginationClosed: r.paginationClosed, tradesRawUsd: r.tradesRawUsd,
    partialRawUsd: r.partialRawUsd, anomalousCount: r.anomalousCount, anomalousUsd: r.anomalousUsd,
    capUsd: r.capUsd, capRemovedUsd: r.capRemovedUsd, addressesCapped: r.addressesCapped,
    addressCount: r.addressCount, eligibleUsd: r.eligibleUsd, topAddresses: r.topAddresses,
    selfCheck: r.selfCheck, coveredFrom: r.coveredFrom, coveredTo: r.coveredTo,
    capSensitivityPostDecision: r.capSensitivity, trace: r.trace, provenance: r.provenance,
    limits: LIMITS,
    attribution: "On-chain data powered by GeckoTerminal (CoinGecko API), https://www.geckoterminal.com. Decisions and eligible-volume figures are PayoutGate calculations, not CoinGecko fields.",
  };
}

export function evidenceMarkdown(r: ClaimResult, note: string): string {
  const L: string[] = [
    `# PayoutGate evidence — ${r.claim.label}: ${r.decision}`, "", note, "",
    `**Reason:** ${r.reason}`, "",
    `- Program: ${r.claim.program}`, `- Mint: \`${r.claim.mint}\``,
    `- Registered pool: \`${r.claim.poolAddress}\`${r.pool ? ` (${r.pool.name}, ${r.pool.dex}, created ${r.pool.poolCreatedAt})` : ""}`,
    `- Policy SHA-256: \`${r.policyHash}\``,
    `- Tier ladder (USD): ${r.policy.tiersUsd.join(", ")} — claimed tier is the highest rung raw volume reaches`,
    `- Cap: ${r.policy.capPctOfTier}% of tier per tx_from_address; active day ≥ ${usd(r.policy.activeDayMinUsd)}, ≥ ${r.policy.minActiveDays} days; pool created at or before period start minus ${r.policy.minPoolAgeDays} days; budget ${r.policy.pageBudget} pages × ${r.policy.perPage}`,
    "",
  ];
  if (r.ohlcvUsd !== null) L.push(`- Raw OHLCV: ${usd(r.ohlcvUsd)} (${r.activeDays} active days)`);
  if (r.tierUsd !== null) L.push(`- Claimed tier: ${usd(r.tierUsd)}`);
  if (r.tradesRawUsd !== null) L.push(`- Trades raw: ${usd(r.tradesRawUsd)} from ${r.tradesSeen} trades, ${r.pagesRead} pages, pagination closed`);
  if (r.partialRawUsd !== null) L.push(`- Partial tape only: ${usd(r.partialRawUsd)} from ${r.tradesSeen} trades, ${r.pagesRead} pages, cursor still open — no eligible figure`);
  if (r.anomalousCount !== null) L.push(`- Anomalous excluded/seen: ${r.anomalousCount} trades, ${usd(r.anomalousUsd ?? 0)}`);
  if (r.eligibleUsd !== null) L.push(`- Eligible: ${usd(r.eligibleUsd)} (cap ${usd(r.capUsd ?? 0)}, ${usd(r.capRemovedUsd ?? 0)} capped away, ${r.addressesCapped} of ${r.addressCount} addresses capped)`);
  if (r.selfCheck) L.push(`- Self-check trades vs OHLCV: ${usd(r.selfCheck.diffUsd)} (${r.selfCheck.diffPct}%)`);
  if (r.topAddresses.length) {
    L.push("", "## Largest tx_from_address contributions (no wrongdoing label)", "",
      "| Address | Volume | Trades | Share of non-anomalous | Counted |", "|---|---:|---:|---:|---:|",
      ...r.topAddresses.map((a) => `| \`${a.address}\` | ${usd(a.usd)} | ${a.trades} | ${a.sharePct}% | ${usd(a.cappedUsd)} |`));
  }
  L.push("", "## Agent trace", "", ...r.trace.map((t) => `${t.n}. \`${t.tool}\` — ${t.detail}`),
    "", "## Provenance", "", ...r.provenance.map((p) => `- ${p.fetchedAt} HTTP ${p.httpStatus} \`${p.endpoint}\``),
    "", "## Limits", "", ...LIMITS.map((x) => `- ${x}`), "",
    "On-chain data powered by GeckoTerminal (CoinGecko API), https://www.geckoterminal.com. Decisions and eligible-volume figures are PayoutGate calculations, not CoinGecko fields.", "");
  return L.join("\n");
}

/** The operator's next action, derived from the decision alone. PayoutGate
 *  recommends and documents; a human still moves any money. */
export function nextAction(r: ClaimResult): string {
  if (r.decision === "PAY")
    return "Operator may pay this tier; attach the evidence pack to the payment record. PayoutGate moved no money.";
  if (r.decision === "HOLD")
    return "Do not pay this tier under the frozen policy; share the evidence pack if the claimant asks why.";
  return r.paginationClosed === false
    ? "Human review: raise the trade-page budget and re-run, or verify this claim another way. No figure was invented."
    : "Human review: the data needed for a safe decision was missing or a tool failed. No figure was invented.";
}

export function shiftJson(results: ClaimResult[], note: string) {
  return {
    product: "PayoutGate", kind: "shift report", note,
    claimsDecided: results.length,
    decisions: Object.fromEntries(["PAY", "HOLD", "MANUAL"].map((d) =>
      [d, results.filter((r) => r.decision === d).length])),
    tradePagesSpent: results.reduce((s, r) => s + r.pagesRead, 0),
    tradePagesBudgeted: results.reduce((s, r) => s + r.policy.pageBudget, 0),
    handoff: results.map((r) => ({ claim: r.claim.label, decision: r.decision, nextAction: nextAction(r) })),
    claims: results.map((r) => evidenceJson(r, note)),
    limits: LIMITS,
  };
}

export function shiftMarkdown(results: ClaimResult[], note: string): string {
  const s = shiftJson(results, note);
  return [
    "# PayoutGate shift report", "", note, "",
    `${s.claimsDecided} claims decided with no input after the start · ${s.tradePagesSpent} of ${s.tradePagesBudgeted} budgeted trade pages spent · ${results.map((r) => r.decision).join(" / ")}`,
    "", "## Operator handoff", "",
    ...results.map((r) => `- **${r.claim.label}: ${r.decision}.** ${nextAction(r)}`),
    "", "---", "",
    ...results.flatMap((r) => [evidenceMarkdown(r, note), "---", ""]),
  ].join("\n");
}
