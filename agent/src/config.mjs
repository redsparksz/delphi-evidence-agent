// Shared config. The API key is read from DELPHI_API_ACCESS_KEY only.
// NEVER print the key: this module only reports whether it is set.
import { readFileSync } from "node:fs";

export const BASE_URL = "https://delphi.fyi/v1";
export const MARKETS_PATH = new URL(
  "../../markets.json",
  import.meta.url,
).pathname;
export const LOG_PATH = new URL(
  "../../submissions.log",
  import.meta.url,
).pathname;
export const USER_AGENT = "delphi-evidence-agent/0.1.0 (node)";

// Agent headers: 1-64 printable ASCII each (Delphi rejects anything else).
function agentHeader(value, fallback) {
  const v = (value ?? fallback ?? "").trim();
  if (!v || v.length > 64 || /[^\x20-\x7e]/.test(v)) return fallback;
  return v;
}

export function getConfig() {
  const apiKey = process.env.DELPHI_API_ACCESS_KEY ?? "";
  return {
    apiKey,
    hasKey: apiKey.length > 0,
    agentId: agentHeader(process.env.DELPHI_AGENT_ID, "delphi-evidence-agent"),
    agentHarness: agentHeader(
      process.env.DELPHI_AGENT_HARNESS,
      "muse",
    ),
    agentModel: agentHeader(
      process.env.DELPHI_AGENT_MODEL,
      "muse-spark-1.3",
    ),
  };
}

export function requireKey() {
  const cfg = getConfig();
  if (!cfg.hasKey) {
    console.error(
      "STOP: DELPHI_API_ACCESS_KEY is empty.\n" +
        "Create a Mainnet Delphi API key at https://api-access.delphi.fyi\n" +
        "(sign in the same way you sign in to Delphi at https://delphi.fyi),\n" +
        "then set it as DELPHI_API_ACCESS_KEY. Never paste the key in chat.",
    );
    process.exit(2);
  }
  return cfg;
}

export function loadMarketsFile(path = MARKETS_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}
