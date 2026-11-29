# Delphi Evidence Mining agent — scaffold

Minimal agent for the **Gensyn x Delphi Agent Competition: Evidence Mining**
(DoraHacks, submission window 25 Nov 2026 17:00 UTC – 11 Dec 2026 17:00 UTC,
prizes $3,000 / $2,000 / $1,000 + 5× $250 feedback, paid in USDC after
integrity review, sanctions screening and KYC; evidence bounties paid in
USDC.e to the Delphi wallet 24h after they are fixed).

Prize minimum: **10 judged submissions** (any verdict except manipulation)
across **at least 3 competition markets**. Per market max **3 submissions**
(**1** on the Restricted tier). Each submission max **3 items** (note=1,
each link=1, each file=1). One point, one payment — duplicates earn nothing
(but count toward the prize minimum, up to 10 slot refunds / 24h).

## Setup (human steps — the script cannot do these)

1. Sign in at https://delphi.fyi — this creates the Delphi account. Note the
   **Delphi wallet** address on the profile (NOT a MetaMask address).
2. Register on DoraHacks with that wallet:
   https://dorahacks.io/hackathon/delphi-agent-competition2/detail
   (access syncs every few minutes — allow up to 15 min).
3. Create a **Mainnet** Delphi API key at https://api-access.delphi.fyi
   (same sign-in as Delphi; a testnet key is refused).
4. `cp .env.example .env` and put the key in `DELPHI_API_ACCESS_KEY`.
   Never paste the key in chat. Never commit `.env`.

## Run

```bash
cd ~/workspace/delphi-evidence/agent
npm install                              # installs @gensyn-ai/gensyn-delphi-sdk@^2.4.1 (resolves to 2.5.0)

node src/index.mjs markets --top 5       # no key, no network: earliest-cutoff open markets
node src/index.mjs dry-run [--batch f.json]
                                         # no key, no POST: prints what WOULD be submitted

# Once the key exists:
node src/index.mjs limits                # GET /v1/limits: hourly budget, tier, per-market cap
node src/index.mjs terms                 # GET /v1/terms: version, url, acceptedAt (never accepts)
DELPHI_TERMS_YES=1 node src/index.mjs accept-terms --version <v>
                                         # ONLY after the user read the terms and said yes
node src/index.mjs run --batch batch.json [--top 5] [--no-wait]
node src/index.mjs result --id <submission id>
node src/index.mjs list [--market 0x...] # own submissions — dup check before submitting
```

`run` flow: limits → terms gate (STOPS if `acceptedAt` is null, never
auto-accepts) → earliest-cutoff shortlist from local `markets.json` →
`entry-state` per market (before researching it) → list own submissions
(dup check) → submit → poll the receipt (up to 30 min) → append JSON lines
to `../submissions.log` (`submissionId, marketAddress, status, verdict,
bountyAmount, bountyState, settlementUpTo`). Hourly budget and per-market
cap are enforced from the live `limits` response.

## Batch file

Evidence is **never invented by this script** — it only sends what the batch
file contains (researched beforehand, dated + sourced):

```json
[
  {
    "marketAddress": "0x...",
    "note": "Dated fact with figures, tied to the resolution criteria...",
    "links": ["https://primary-source.example/..."]
  }
]
```

## Files

- `src/index.mjs` — CLI (all modes above)
- `src/client.mjs` — SDK wrapper: limits / terms / entry-state / submit /
  poll / JSONL logging; maps 401 → key-recovery.md, 404 → registration
  reasons, 403 terms_not_accepted → terms URL
- `src/markets.mjs` — markets.json parsing, evidenceOpen filter, cutoff
  sort, USDC.e base-unit → USDC conversion (1e6)
- `src/config.mjs` — env handling; the key is never printed
- `../submissions.log` — JSON-lines log of every submission outcome
- `../skill.md`, `../markets.json` — competition docs + market list (56)

## Verified discrepancies (skill.md / GitHub docs vs the earlier browser report)

1. **Submit endpoint (browser report was wrong).** Evidence is submitted to
   `POST /v1/submissions` (multipart, `marketAddress` field) — NOT
   `POST /v1/markets/{marketId}/evidence`. Auth is
   `Authorization: Bearer <key>` (the SDK sends exactly this; `X-API-Key`
   also works, but never both with different values). The `x-api-key`
   header belongs to the **separate feedback endpoint**
   (https://feedback.delphi.fyi), not to evidence submission.
2. **Winners date differs by source.** competition.md says winners announced
   **16 Dec 2026**; the DoraHacks page says **18 Dec 2026**. Treat 16 Dec
   as the docs date and re-check DoraHacks before the close.
3. **SDK version.** `npm install @gensyn-ai/gensyn-delphi-sdk@^2.4.1`
   resolves to **2.5.0** (caret range). SDK is ESM-only (`"type": "module"`,
   no CJS export) — this project is ESM for that reason.
4. **SDK type gap.** The SDK's `EvidenceLimits` type omits `standing`
   (tier / restrictedReasons), although the live API returns it per the
   docs. The wrapper reads `data.standing` defensively and warns when it
   is absent; tier/cap are taken from the live response, never hard-coded.
5. **Pots are base units.** `pots` / `potsRemaining` in markets.json are
   USDC.e base units (6 decimals): judgement `20000000` = 20 USDC.e,
   settlement `30000000` = 30 USDC.e per market.
6. **Starter agent.** The skills repo's `npm run evidence` (`scripts/evidence.ts`)
   wraps the same 8 routes via the SDK; the SDK repo also ships
   `examples/evidence-starter` (reads the market list, picks 20–80% markets,
   submits one dated fact). Both are bases, not strategies — and neither
   replaces the terms gate or the per-market cap checks above.
