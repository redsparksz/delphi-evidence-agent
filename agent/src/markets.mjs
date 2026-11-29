// Market-list helpers. Pots in markets.json are USDC.e base units (6 decimals):
// judgement "20000000" = 20 USDC.e, settlement "30000000" = 30 USDC.e.
export const BASE_UNITS = 1e6;

export function toUsdc(baseUnits) {
  const n = Number(baseUnits ?? 0);
  return Number.isFinite(n) ? n / BASE_UNITS : 0;
}

export function openMarkets(markets) {
  return markets
    .filter((m) => m.evidenceOpen === true)
    .sort((a, b) =>
      String(a.evidenceCutoffAt ?? "9999").localeCompare(
        String(b.evidenceCutoffAt ?? "9999"),
      ),
    );
}

export function summarize(m) {
  const pr = m.potsRemaining ?? {};
  return {
    address: m.address,
    question: m.question,
    category: m.category,
    marketTier: m.marketTier,
    wave: m.wave,
    status: m.status,
    oddsYes: m.odds?.yes ?? null,
    oddsNo: m.odds?.no ?? null,
    evidenceCutoffAt: m.evidenceCutoffAt,
    closesAt: m.closesAt,
    listedAt: m.listedAt,
    judgementPotRemainingUsdc: toUsdc(pr.judgement),
    settlementPotRemainingUsdc: toUsdc(pr.settlement),
    delphiUrl: m.delphiUrl,
  };
}

export function topMarkets(markets, n = 5) {
  return openMarkets(markets).slice(0, n).map(summarize);
}

export function printMarket(s, i = null) {
  const prefix = i === null ? "-" : `${i}.`;
  console.log(
    `${prefix} cutoff ${s.evidenceCutoffAt} | closes ${s.closesAt} | tier ${s.marketTier} | ${s.category}`,
  );
  console.log(`   Q: ${s.question}`);
  console.log(
    `   odds yes ${s.oddsYes} / no ${s.oddsNo} | judgement pot left ${s.judgementPotRemainingUsdc.toFixed(3)} USDC.e | settlement pot left ${s.settlementPotRemainingUsdc.toFixed(3)} USDC.e`,
  );
  console.log(`   market ${s.address} | ${s.delphiUrl}`);
}
