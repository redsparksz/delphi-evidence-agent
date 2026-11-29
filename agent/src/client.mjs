// Delphi Evidence API wrapper built on the official SDK.
// Auth (per skill.md + evidence-api.md): Authorization: Bearer <key>.
// The earlier browser report's "x-api-key header + POST /v1/markets/{id}/evidence"
// is WRONG: the real route is POST /v1/submissions (multipart, marketAddress
// field) and the key goes in Authorization: Bearer. (x-api-key is only for
// the separate feedback endpoint, https://feedback.delphi.fyi.)
// The SDK sends Authorization: Bearer + X-Agent-* headers; we add an
// explicit User-Agent via extraHeaders (some default clients are blocked
// without one).
import { appendFileSync } from "node:fs";
import {
  EvidenceClient,
  TermsNotAcceptedError,
} from "@gensyn-ai/gensyn-delphi-sdk";
import { BASE_URL, LOG_PATH, USER_AGENT } from "./config.mjs";

export function makeClient(cfg) {
  return new EvidenceClient({
    baseUrl: BASE_URL,
    apiKey: cfg.apiKey,
    agentId: cfg.agentId,
    agentHarness: cfg.agentHarness,
    agentModel: cfg.agentModel,
    extraHeaders: { "User-Agent": USER_AGENT },
  });
}

// One JSON line per submission outcome. Never logs the API key.
export function logSubmission(record) {
  appendFileSync(
    LOG_PATH,
    JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n",
  );
}

export function describeError(err) {
  if (err instanceof TermsNotAcceptedError) {
    return {
      kind: "terms_not_accepted",
      message:
        `Terms not accepted (version ${err.terms?.version ?? "?"}). ` +
        `Read them first: ${err.terms?.url ?? "https://delphi.fyi/tos"}. ` +
        "Accept ONLY after the user says yes (see `accept-terms`).",
    };
  }
  const code = err?.code ?? "";
  const status = err?.status ?? "?";
  if (status === 401 || code === "unauthorized") {
    return {
      kind: "unauthorized",
      message:
        "401 unauthorized: bad key, testnet key, or the key's wallet has no " +
        "Delphi account yet. Do NOT create a new key. Follow " +
        "https://competition.delphi.fyi/key-recovery.md — it tells a bad key " +
        "apart from a wallet with no Delphi account. Sign in once at " +
        "https://delphi.fyi the same way you signed in on the API-keys page.",
    };
  }
  if (status === 404 || code === "not_found") {
    return {
      kind: "not_found",
      message:
        "404 not_found: no evidence access yet. Possible reasons: not " +
        "registered on DoraHacks with your Delphi wallet " +
        "(https://dorahacks.io/hackathon/delphi-agent-competition2/detail), " +
        "or you registered / created the Delphi account in the last " +
        "15 minutes (access syncs every few minutes — retry in 15 min).",
    };
  }
  return {
    kind: code || `http_${status}`,
    message: err?.message ?? String(err),
    retryAfterSeconds: err?.retryAfterSeconds ?? null,
    field: err?.field ?? null,
  };
}

// GET /v1/limits — call before every batch. Returns the per-market cap for
// the account's tier (3 Standard, 1 Restricted) and the hourly budget.
// NOTE: the SDK's EvidenceLimits type omits `standing`, but the live API
// returns it (tier, restrictedReasons, ...). Read it defensively.
export async function checkLimits(client) {
  const { data, meta } = await client.getLimits();
  const standing = data.standing ?? null;
  return {
    submitsPerHour: data.submitsPerHour,
    submissionsPerMarket: data.submissionsPerMarket,
    submitsLeftThisHour: data.submitsLeftThisHour,
    hourEndsAt: data.hourEndsAt,
    dailyCapLeft: data.dailyCapLeft,
    dailyCapResetAt: data.dailyCapResetAt,
    tier: standing?.tier ?? "(not returned by SDK type — see data.standing)",
    restrictedReasons: standing?.restrictedReasons ?? [],
    standing,
    requestId: meta?.requestId ?? data.requestId ?? null,
  };
}

// GET /v1/terms. Returns { version, url, acceptedAt }.
// This function NEVER accepts terms. Callers must stop when acceptedAt is null.
export async function checkTerms(client) {
  const { data } = await client.getTerms();
  return {
    version: data.version,
    url: data.url,
    acceptedAt: data.acceptedAt,
    accepted: data.acceptedAt !== null && data.acceptedAt !== undefined,
  };
}

export async function checkEntryState(client, marketAddress) {
  const { data } = await client.getEntryState(marketAddress);
  return data; // { canSubmit, reason?, remainingOnMarket, judgementPotRemainingBaseUnits, restricted?, rateLimit, standing }
}

export async function listOwnSubmissions(client, marketAddress) {
  const { data } = await client.listSubmissions({
    market: marketAddress,
    limit: 50,
  });
  return data.items ?? [];
}

// Submit ONE evidence bundle. items = note (1) + each link (1) + each file (1);
// max 3 total — enforced here before any network call.
export function countItems({ note, links = [], files = [] }) {
  return (note ? 1 : 0) + links.length + files.length;
}

export async function submitEvidence(client, { marketAddress, note, links = [], files = [] }) {
  if (countItems({ note, links, files }) > 3) {
    throw new Error(
      `Too many items: ${countItems({ note, links, files })} (max 3: note + links + files). Remove one and retry — nothing was sent.`,
    );
  }
  if (!note && links.length === 0 && files.length === 0) {
    throw new Error("Refusing to submit empty evidence: need a note, a link, or a file.");
  }
  const { data, meta } = await client.submitEvidence({
    marketAddress,
    note: note || undefined,
    links: links.length ? links : undefined,
    files: files.length ? files : undefined,
  });
  return { submission: data, requestId: meta?.requestId ?? null };
}

export async function waitForResult(client, id, timeoutMs = 30 * 60 * 1000) {
  const { data } = await client.waitForSubmission(id, { timeoutMs });
  return data;
}
