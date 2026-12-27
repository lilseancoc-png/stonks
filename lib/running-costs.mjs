// Running costs (2026-11-30, owner request): what it costs to run Mingstreet
// each day, against a budget the Owners set, and who pays for each service.
// Spec: docs/running-costs.md. Shown on Owner · Admin → Running costs.
//
// The only cost that changes with use is AI (Claude, plus the Gemini
// fallback); every call is priced as it happens (lib/ai-cost-history.mjs).
// Everything else is a plan: free today, with a monthly price the Owners
// type in on the page if that changes. The budget is a display line and a
// warning only: nothing here stops, skips or delays an AI call, so no pick,
// grade or engine trade can change because of it.
//
// The Owner Settings rows (tab "Costs", lib/owner-settings.mjs) are read by
// the bake here, from the environment, and saved into ai-cost-history.json as
// `config`, so the page has the last applied values even when the settings
// endpoint is down. The page itself reads the live values from
// /api/auth/owner-settings, so a change shows at once.

export const COST_PAYERS = Object.freeze([
  ["unset", "Not set"],
  ["minime", "MiniMe"],
  ["lilsean", "LilSean"],
  ["shared", "Shared"],
  ["free", "Free plan, nobody pays"],
]);
const PAYER_IDS = new Set(COST_PAYERS.map(([id]) => id));

export const COST_BUDGET_DEFAULT = 6;      // USD per trading day (owner, 2026-12-07, 23/5 engine runs; 4.5 from 2026-12-03, 4 from 2026-11-30, 3 from 2026-11-29)
export const COST_CREDIT_DEFAULT = 100;    // USD per month of Claude credit

// Services the site pays for, or could. `payerKey` / `usdKey` are the Owner
// Settings rows; `per` is how the Owner types the price ("year" is divided by
// 12 for the monthly total).
export const COST_SERVICES = Object.freeze([
  { id: "claude", label: "Claude API", kind: "metered", payerKey: "COST_PAYER_CLAUDE", payerDefault: "minime",
    what: "Every scheduled AI call: the news read, the Top Picks grader, market themes, briefs and earnings-call summaries.",
    tracked: "Priced per call from the token counts Anthropic returns, at Anthropic's list prices. With an admin key, Anthropic's own bill is shown beside it." },
  { id: "gemini", label: "Gemini API (backup)", kind: "metered", payerKey: "COST_PAYER_GEMINI", payerDefault: "unset",
    what: "Only used when a Claude call fails and the Gemini fallback is on.",
    tracked: "Priced per call from Google's token counts at the paid rates. Google's own bill needs a billing export and is not read." },
  { id: "vercel", label: "Vercel", kind: "plan", plan: "Hobby (free)", payerKey: "COST_PAYER_VERCEL", payerDefault: "free", usdKey: "COST_VERCEL_USD", per: "month",
    what: "Hosts the site and its server functions." },
  { id: "r2", label: "Cloudflare R2", kind: "plan", plan: "Free tier (10 GB)", payerKey: "COST_PAYER_R2", payerDefault: "free", usdKey: "COST_R2_USD", per: "month",
    what: "The private data store every build reads and writes." },
  { id: "github", label: "GitHub", kind: "plan", plan: "Free (public repo, Actions included)", payerKey: "COST_PAYER_GITHUB", payerDefault: "free", usdKey: "COST_GITHUB_USD", per: "month",
    what: "The code and the scheduled builds (GitHub Actions)." },
  { id: "domain", label: "Domain (mingstreet.app)", kind: "plan", plan: "Yearly renewal", payerKey: "COST_PAYER_DOMAIN", payerDefault: "unset", usdKey: "COST_DOMAIN_USD", per: "year",
    what: "The site's web address." },
  { id: "other", label: "Other subscriptions", kind: "plan", plan: "Anything else (a data feed, a Vercel Pro upgrade…)", payerKey: "COST_PAYER_OTHER", payerDefault: "unset", usdKey: "COST_OTHER_USD", per: "month",
    what: "Add any paid plan the site uses that is not listed here." },
]);

// Used by the site and free today; listed so nothing is forgotten.
export const COST_FREE_SERVICES = Object.freeze([
  ["cron-job.org", "Starts the on-time builds"],
  ["PropLine odds API", "Sports lines, free key"],
  ["Webull OpenAPI", "Paper trading account"],
  ["Market data", "Yahoo, SEC, FRED, BLS, Treasury, OpenFIGI, GDELT, CBOE"],
  ["Discord", "Owner sign-in and alerts"],
]);

const num = (v, lo, hi, dflt) => {
  if (v == null || String(v).trim() === "") return dflt;
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt;
};
const payer = (v, dflt) => (PAYER_IDS.has(String(v || "").trim()) ? String(v).trim() : dflt);

// The bake's copy of the Owner's cost settings (scripts/owner-settings-env.mjs
// puts them in the environment first). Each key is read by name so the
// Owner Settings smoke test can see that every row is used.
export function runningCostsConfigFromEnv(env = {}, { at = new Date().toISOString() } = {}) {
  const payers = {
    claude: payer(env.COST_PAYER_CLAUDE, "minime"),
    gemini: payer(env.COST_PAYER_GEMINI, "unset"),
    vercel: payer(env.COST_PAYER_VERCEL, "free"),
    r2: payer(env.COST_PAYER_R2, "free"),
    github: payer(env.COST_PAYER_GITHUB, "free"),
    domain: payer(env.COST_PAYER_DOMAIN, "unset"),
    other: payer(env.COST_PAYER_OTHER, "unset"),
  };
  const prices = {
    vercel: num(env.COST_VERCEL_USD, 0, 1000, 0),
    r2: num(env.COST_R2_USD, 0, 1000, 0),
    github: num(env.COST_GITHUB_USD, 0, 1000, 0),
    domain: num(env.COST_DOMAIN_USD, 0, 1000, 0),
    other: num(env.COST_OTHER_USD, 0, 1000, 0),
  };
  return {
    at,
    budgetPerTradingDay: num(env.COST_BUDGET_DAY_USD, 0.25, 50, COST_BUDGET_DEFAULT),
    monthlyCredit: num(env.COST_CLAUDE_CREDIT_USD, 0, 1000, COST_CREDIT_DEFAULT),
    services: Object.fromEntries(COST_SERVICES.map((s) => [s.id, {
      payer: payers[s.id],
      ...(s.usdKey ? { price: prices[s.id], per: s.per, monthlyUsd: Math.round((s.per === "year" ? prices[s.id] / 12 : prices[s.id]) * 100) / 100 } : {}),
    }])),
  };
}

// Which provider a model id belongs to.
export function providerOfModel(model) {
  const m = String(model || "");
  if (m.startsWith("claude-")) return "claude";
  if (m.startsWith("gemini")) return "gemini";
  if (/^(?:gpt-|chatgpt-|o\d)/.test(m)) return "openai";
  return "other";
}

// Plain names for the AI call types in the usage ledger. Brief calls are
// logged as brief-<kind> and shown as "Briefs".
export const AI_CALL_TYPE_LABELS = Object.freeze({
  "ticker-judgment": "Stock news read",
  "ticker-judgment-cache": "News read cache",
  "pick-thesis": "Top Picks grader",
  "pick-thesis-research": "Top Picks web research",
  narratives: "Market themes",
  news: "News read",
  fundamentals: "Fundamentals read",
  signals: "News signals",
  "earnings-call": "Earnings-call summaries",
  "earnings-season": "Earnings season read",
  "corporate-structure": "Leadership read",
  "event-second-check": "Event desk: second check",
  "event-second-check-key": "Event desk: answer-key run",
  "event-desk-read": "Event desk: card reads",
  "nightly-analyst": "Nightly AI analyst",
  "storyline-read": "Company storylines",
  "grader-check": "Blind check of the grader",
  "news-text-test": "Fuller news text test",
});
