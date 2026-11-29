// Delphi Evidence Mining agent — CLI.
//   node src/index.mjs limits                  # GET /v1/limits only (needs key)
//   node src/index.mjs terms                   # GET /v1/terms only (needs key)
//   node src/index.mjs accept-terms --version <v>
//                                              # ONLY with DELPHI_TERMS_YES=1 in env (explicit user yes)
//   node src/index.mjs markets [--top N]       # local markets.json, no key/network
//   node src/index.mjs dry-run [--batch f.json]# no key/network POST; prints what WOULD be submitted
//   node src/index.mjs run --batch f.json [--top N] [--no-wait]
//                                              # live: limits -> terms gate -> entry-state -> submit -> poll -> log
//   node src/index.mjs result --id <id>        # read one submission result
//   node src/index.mjs list [--market 0x..]    # list own submissions (dup check)
//
// Batch file format (evidence is NEVER invented by this script — it only
// sends what the batch file contains, researched beforehand):
//   [ { "marketAddress": "0x...", "note": "...", "links": ["https://..."] } ]
// Each submission: max 3 items total (note=1, each link=1, each file=1).
// Outcomes are appended as JSON lines to ../submissions.log
// (id, marketAddress, verdict, bounty, settlementUpTo, requestId).
import { readFileSync, existsSync } from "node:fs";
import {
  getConfig,
  requireKey,
  loadMarketsFile,
  LOG_PATH,
} from "./config.mjs";
import {
  makeClient,
  checkLimits,
  checkTerms,
  checkEntryState,
  listOwnSubmissions,
  submitEvidence,
  waitForResult,
  countItems,
  logSubmission,
  describeError,
} from "./client.mjs";
import { openMarkets, topMarkets, summarize, printMarket } from "./markets.mjs";

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name, def = null) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const hasFlag = (name) => args.includes(name);

function fail(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

function printLimits(l) {
  console.log(`submitsPerHour: ${l.submitsPerHour} | left this hour: ${l.submitsLeftThisHour} | hour ends: ${l.hourEndsAt}`);
  console.log(`submissionsPerMarket: ${l.submissionsPerMarket} | tier: ${l.tier}`);
  if (l.restrictedReasons?.length)
    console.log(`RESTRICTED — reasons: ${l.restrictedReasons.join(", ")}`);
  console.log(`dailyCapLeft: ${l.dailyCapLeft} USDC.e base units | daily cap resets: ${l.dailyCapResetAt ?? "n/a"}`);
  if (l.requestId) console.log(`requestId: ${l.requestId}`);
}

async function cmdLimits() {
  const client = makeClient(requireKey());
  try {
    printLimits(await checkLimits(client));
  } catch (e) {
    fail(`limits failed: ${describeError(e).message}`);
  }
}

async function cmdTerms() {
  const client = makeClient(requireKey());
  try {
    const t = await checkTerms(client);
    console.log(`terms version: ${t.version}`);
    console.log(`terms url: ${t.url}`);
    console.log(`acceptedAt: ${t.acceptedAt ?? "null — NOT accepted"}`);
    if (!t.accepted)
      console.log(
        "STOP: accept the terms only after the user says yes:\n" +
          `  DELPHI_TERMS_YES=1 node src/index.mjs accept-terms --version ${t.version}\n` +
          "This script never auto-accepts.",
      );
  } catch (e) {
    fail(`terms check failed: ${describeError(e).message}`);
  }
}

async function cmdAcceptTerms() {
  if (process.env.DELPHI_TERMS_YES !== "1")
    fail(
      "Refusing to accept terms: set DELPHI_TERMS_YES=1 in the environment for this one command.\n" +
        "That env var is the explicit user yes. Without it, nothing is accepted.",
      3,
    );
  const version = flag("--version");
  if (!version) fail("Usage: accept-terms --version <version from `terms`>", 2);
  const client = makeClient(requireKey());
  try {
    const current = await checkTerms(client);
    if (current.version !== version)
      fail(
        `Version mismatch: current terms are ${current.version}, you passed ${version}. Re-read with \`terms\` and use the current version.`,
        2,
      );
    const { data } = await client.acceptTerms(version);
    console.log(`Terms accepted: version ${data.version} at ${data.acceptedAt}`);
  } catch (e) {
    fail(`accept-terms failed: ${describeError(e).message}`);
  }
}

function cmdMarkets() {
  const n = Number(flag("--top", "5"));
  const markets = loadMarketsFile();
  const open = openMarkets(markets);
  console.log(
    `${open.length} of ${markets.length} competition markets have evidenceOpen=true (local markets.json). Top ${n} by earliest evidenceCutoffAt:`,
  );
  topMarkets(markets, n).forEach((s, i) => printMarket(s, i + 1));
}

function loadBatch(path) {
  if (!path) fail("A batch file is required: --batch submissions.json (see README for format).", 2);
  if (!existsSync(path)) fail(`Batch file not found: ${path}`, 2);
  const batch = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(batch)) fail("Batch file must be a JSON array.", 2);
  return batch;
}

// Count already-used slots per market from the local submissions log
// (defensive; entry-state is authoritative at run time).
function usedSlotsFromLog() {
  const used = {};
  if (!existsSync(LOG_PATH)) return used;
  for (const line of readFileSync(LOG_PATH, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r.marketAddress && r.status !== "duplicate-refunded")
        used[r.marketAddress] = (used[r.marketAddress] ?? 0) + 1;
    } catch { /* ignore corrupt lines */ }
  }
  return used;
}

function cmdDryRun() {
  const markets = loadMarketsFile();
  const byAddr = new Map(markets.map((m) => [m.address.toLowerCase(), m]));
  console.log("DRY-RUN — no key used, no network calls, nothing submitted.");
  const open = openMarkets(markets);
  console.log(`${open.length} of ${markets.length} markets open. Top 5 by earliest cutoff:`);
  topMarkets(markets, 5).forEach((s, i) => printMarket(s, i + 1));

  const batchPath = flag("--batch");
  if (!batchPath) {
    console.log("\nNo --batch given: shortlist only. To preview submissions, pass a batch file.");
    return;
  }
  const batch = loadBatch(batchPath);
  const used = usedSlotsFromLog();
  console.log(`\nBatch: ${batch.length} item(s) — what WOULD be submitted:`);
  for (const [i, item] of batch.entries()) {
    const m = byAddr.get(String(item.marketAddress ?? "").toLowerCase());
    const items = countItems(item);
    console.log(`\n[${i + 1}] market ${item.marketAddress}`);
    if (!m) { console.log("  !! NOT in local markets.json — would be refused (market_not_found)."); continue; }
    console.log(`  Q: ${m.question}`);
    console.log(`  evidenceOpen: ${m.evidenceOpen} | cutoff: ${m.evidenceCutoffAt}`);
    console.log(`  items: ${items}/3 ${items > 3 ? "!! OVER LIMIT — would be refused" : "ok"}`);
    console.log(`  already-used slots (local log): ${used[item.marketAddress] ?? 0} / 3 per market`);
    console.log(`  note (${(item.note ?? "").length} chars, max 8000): ${(item.note ?? "").slice(0, 200)}${(item.note ?? "").length > 200 ? "…" : ""}`);
    for (const l of item.links ?? []) console.log(`  link: ${l}`);
    if (!item.note && !(item.links ?? []).length)
      console.log("  !! EMPTY — would be refused. Evidence must be researched first; this script never invents it.");
  }
}

async function cmdRun() {
  const cfg = requireKey();
  const client = makeClient(cfg);
  const batch = loadBatch(flag("--batch"));
  const topN = Number(flag("--top", "5"));
  const noWait = hasFlag("--no-wait");

  // 1. Limits before each batch.
  let limits;
  try {
    limits = await checkLimits(client);
  } catch (e) {
    fail(`limits check failed: ${describeError(e).message}`);
  }
  printLimits(limits);
  const perMarketCap = limits.submissionsPerMarket || 3;
  if (limits.tier === "restricted" || (limits.restrictedReasons?.length ?? 0) > 0)
    console.log(`Restricted tier: per-market cap is ${perMarketCap}. Reasons: ${(limits.restrictedReasons ?? []).join(", ")}`);
  if (limits.submitsLeftThisHour <= 0)
    fail(`Hourly budget exhausted (0 left, hour ends ${limits.hourEndsAt}). Stop — retry next hour.`);
  let hourBudget = limits.submitsLeftThisHour;

  // 2. Terms gate — STOP if not accepted, never auto-accept.
  let terms;
  try {
    terms = await checkTerms(client);
  } catch (e) {
    fail(`terms check failed: ${describeError(e).message}`);
  }
  if (!terms.accepted) {
    fail(
      `STOP: terms version ${terms.version} not accepted.\nRead them: ${terms.url}\n` +
        "Accept only after the user says yes:\n" +
        `  DELPHI_TERMS_YES=1 node src/index.mjs accept-terms --version ${terms.version}\n` +
        "Nothing was researched or submitted.",
      3,
    );
  }
  console.log(`Terms accepted: version ${terms.version} at ${terms.acceptedAt}`);

  // 3. Market shortlist (local file, earliest cutoff first).
  const markets = loadMarketsFile();
  const shortlist = openMarkets(markets).slice(0, topN);
  console.log(`Shortlist: ${shortlist.length} earliest-cutoff open markets (of ${openMarkets(markets).length} open).`);

  for (const item of batch) {
    if (hourBudget <= 0) { console.log("Hourly budget exhausted — stopping batch."); break; }
    const m = shortlist.find((x) => x.address.toLowerCase() === String(item.marketAddress ?? "").toLowerCase());
    if (!m) {
      console.log(`SKIP ${item.marketAddress}: not in the earliest-cutoff shortlist or not evidenceOpen.`);
      continue;
    }
    // 4. Entry state BEFORE researching/submitting this market.
    let entry;
    try {
      entry = await checkEntryState(client, m.address);
    } catch (e) {
      console.log(`SKIP ${m.address}: entry-state failed: ${describeError(e).message}`);
      continue;
    }
    if (!entry.canSubmit) {
      console.log(`SKIP ${m.address}: canSubmit=false (reason: ${entry.reason ?? "?"}, remainingOnMarket: ${entry.remainingOnMarket}).`);
      continue;
    }
    if (entry.remainingOnMarket <= 0) {
      console.log(`SKIP ${m.address}: per-market cap reached (remainingOnMarket 0).`);
      continue;
    }
    // 5. Dup check: read own submissions for this market first.
    let own = [];
    try {
      own = await listOwnSubmissions(client, m.address);
    } catch (e) {
      console.log(`WARN ${m.address}: could not list own submissions (${describeError(e).message}) — proceeding, entry-state is authoritative.`);
    }
    const used = own.filter((s) => s.status !== "rejected" || s.code !== "duplicate").length;
    if (used >= perMarketCap) {
      console.log(`SKIP ${m.address}: already used ${used}/${perMarketCap} slots on this market.`);
      continue;
    }
    if (countItems(item) > 3) {
      console.log(`SKIP ${m.address}: ${countItems(item)} items > max 3. Remove one and retry.`);
      continue;
    }

    // 6. Submit, then read the receipt.
    console.log(`SUBMIT ${m.address}: ${m.question.slice(0, 80)}…`);
    let sub;
    try {
      ({ submission: sub } = await submitEvidence(client, item));
    } catch (e) {
      const d = describeError(e);
      console.log(`SUBMIT FAILED ${m.address}: ${d.message}`);
      logSubmission({ marketAddress: m.address, status: "submit_error", error: d.kind, note: (item.note ?? "").slice(0, 120) });
      if (d.kind === "terms_not_accepted") fail("Terms were revoked/changed — re-accept before continuing.", 3);
      continue;
    }
    hourBudget -= 1;
    console.log(`  -> id ${sub.id} status ${sub.status} (requestId logged)`);
    logSubmission({
      marketAddress: m.address,
      submissionId: sub.id,
      status: sub.status,
      markets: sub.markets ?? [],
    });

    if (noWait) { console.log("  --no-wait: result not polled; check later with `result --id`."); continue; }
    try {
      const result = await waitForResult(client, sub.id);
      const line = result.markets?.[0] ?? {};
      console.log(`  verdict: ${line.verdict ?? result.status} | reason: ${line.reason ?? ""} | bounty: ${line.bounty ? `${line.bounty.amount} base units (${line.bounty.state})` : "n/a"} | settlementUpTo: ${line.settlementUpTo ?? "n/a"}`);
      logSubmission({
        marketAddress: m.address,
        submissionId: result.id,
        status: result.status,
        verdict: line.verdict ?? null,
        reason: line.reason ?? null,
        bountyAmount: line.bounty?.amount ?? null,
        bountyState: line.bounty?.state ?? null,
        zeroPayReason: line.zeroPayReason ?? null,
        settlementUpTo: line.settlementUpTo ?? null,
      });
    } catch (e) {
      console.log(`  result polling timed out for ${sub.id} (still queued/judging). Re-check later: node src/index.mjs result --id ${sub.id}`);
    }
  }
  console.log(`Done. Outcomes logged to ${LOG_PATH}`);
}

async function cmdResult() {
  const id = flag("--id");
  if (!id) fail("Usage: result --id <submission id>", 2);
  const client = makeClient(requireKey());
  try {
    const { data } = await client.getSubmission(id);
    console.log(JSON.stringify(data, null, 2));
  } catch (e) {
    fail(`result failed: ${describeError(e).message}`);
  }
}

async function cmdList() {
  const client = makeClient(requireKey());
  try {
    const { data } = await client.listSubmissions({
      market: flag("--market") ?? undefined,
      limit: 50,
    });
    for (const s of data.items ?? []) {
      const mk = s.markets?.[0];
      console.log(`${s.id} | ${s.status} | market ${mk?.marketAddress ?? "?"} | verdict ${mk?.verdict ?? "-"} | bounty ${mk?.bounty?.amount ?? "-"} (${mk?.bounty?.state ?? "-"}) | ${s.createdAt}`);
    }
    if (data.nextCursor) console.log(`(more pages: nextCursor ${data.nextCursor})`);
  } catch (e) {
    fail(`list failed: ${describeError(e).message}`);
  }
}

const commands = { limits: cmdLimits, terms: cmdTerms, "accept-terms": cmdAcceptTerms, markets: cmdMarkets, "dry-run": cmdDryRun, run: cmdRun, result: cmdResult, list: cmdList };
if (!commands[cmd]) {
  console.log(
    "Usage: node src/index.mjs <limits|terms|accept-terms|markets|dry-run|run|result|list> [options]\n" +
      "  limits                    GET /v1/limits (needs DELPHI_API_ACCESS_KEY)\n" +
      "  terms                     GET /v1/terms (needs key; never accepts)\n" +
      "  accept-terms --version V  needs DELPHI_TERMS_YES=1 (explicit user yes)\n" +
      "  markets [--top N]         local markets.json shortlist, no key/network\n" +
      "  dry-run [--batch f.json]  no POST; prints what WOULD be submitted\n" +
      "  run --batch f.json        live submit (limits -> terms gate -> entry-state -> submit -> poll -> log)\n" +
      "  result --id <id>          read one submission result\n" +
      "  list [--market 0x..]      list own submissions (dup check)",
  );
  process.exit(2);
}
await commands[cmd]();
