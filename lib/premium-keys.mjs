// Private-data classification — which data/ keys require an Owner session.
//
// This module is the SINGLE source of truth for that split, shared by the Edge
// data router and the Node api/data reader. Keep it dependency-free + Edge-safe.
//
// Most research remains public and needs no login. The Owner analysis,
// idea/record tabs, Owner Lab, their accumulating state/shared watchlist, and
// internal bookkeeping stay private. Keys are data/-relative pathnames exactly
// as stored.
// data-ownership.mjs is itself import-free and Edge-safe; it owns the matcher.
import { AI_REJECTION_SCORECARD_KEY, isAiRejectionKey, isEvidenceRecordKey, isUnifiedSignalKey, isEarningsForecastKey, isPicksRunArchiveKey, isAlpacaNewsKey } from "./data-ownership.mjs";

const RETIRED_KEYS = new Set([
  "day-trading.json",
  "day-trading-history.json",
]);

// Link map is Owner-only. Flip this one line to serve link-map.json on the
// public cache path. In PREMIUM_KEYS it also gets ROLE_RESTRICTED_KEYS'
// Owner claims (derived below), so no separate role check is needed.
export const LINK_MAP_OWNER_ONLY = true;

const PREMIUM_KEYS = new Set([
  // Grades, saved grade returns and directional story research are Owner-only.
  "grades.json",
  "grades-daily.json",
  "trends.json",
  "trends-history.json",
  "flow-explanations.json",
  // Owner cross-asset tape, scenario tree and regime history.
  "market-analysis.json",
  "owner-market-brief.json",
  "unified-signal.json",
  // The Unified Signal's forward record and the data archive's status
  // (2026-12-04): Owner research and storage detail.
  "unified-signal-record.json",
  "data-archive-status.json",
  // The nightly AI analyst's notes (2026-12-22, docs/nightly-analyst.md): the
  // engines' and Top Picks' trades, Webull fills and AI spend, read by an AI.
  "nightly-analyst.json",
  // The blind check of the AI grader (2026-12-23, docs/grader-check.md): the
  // grader's questions and answers, with tickers and sides.
  "grader-check.json",
  // Owner bottom-stage read and its false-positive history.
  "bottom-tracker.json",
  // What the Top Picks event engine would do with each report this week
  // (the public earnings-week.json board carries no plan).
  "earnings-week-plan.json",
  // The Brief's written prose per day for Past days (2026-11-07). The public
  // boundary already strips that prose from briefs.json, so its log is Owner-only.
  "market-days-briefs.json",
  "historical-data.json",
  "historical-source-history.json",
  "party-tracker.json",
  "forced-liquidation.json",
  // Hot funds, leveraged ETF rebalance and cluster selloffs, plus the 13F
  // collection state behind them (price tables, CUSIP maps, fund history).
  "leverage-distress.json",
  "leverage-distress-state.json",
  // Owner idea desks and their accumulating state.
  "picks.json",
  "top-picks-approval.json",
  "top-picks-market-study.json",
  "picks-open.json",
  // LEAPS list. Owner-only the same way as the other idea desks: isPremiumKey,
  // isRoleRestrictedKey, and roleClaimForKey all follow PREMIUM_KEYS.
  "leaps-picks.json",
  // Retired 0DTE roster/record objects can still survive in the private store;
  // keep them Owner-only until they are explicitly deleted from that store.
  "picks-0dte.json",
  "picks-0dte-accuracy.json",
  "auto-picks.json",
  "stock-picks.json",
  "sector-rotation.json",
  "sector-rotation-log.json",
  "leveraged-etfs.json",
  "leveraged-etfs-log.json",
  // Owner Track Record and its supporting churn / grade-history sidecars.
  "picks-accuracy.json",
  "track-record-reset.json",
  "webull-track-record-reset.json",
  "grade-research.json",
  // Top Picks outcome rows + random control book, and the tests-and-gates
  // board built from them (lib/picks-outcomes.mjs, lib/evidence-board.mjs).
  "picks-outcomes.json",
  "evidence-board.json",
  // Regime Lab (lib/regime-lab/, 2026-11-09): market labels, shadow playbook
  // books, the headline oracle and the test catalog. Owner Lab only.
  "regime-lab.json",
  // Self-improving loop (lib/self-loop/, 2026-11-09): the prediction ledger
  // with its score history, and the Owner Lab "Loop" view built from it.
  "picks-loop-state.json",
  "picks-loop.json",
  // The Owner's self-tuning clicks (api/auth "picks-loop"), request-time.
  "picks-loop-control.json",
  "event-desk-decisions.json",
  // Quant labs (lib/labs/, 2026-11-16): market fall and recovery odds, the
  // calibration lab, the research registry, factor and volatility reads per
  // stock and the annual-report text changes, plus the labs' internal state
  // (logged chances, the weekly factor panel, stored report sections).
  "quant-labs.json",
  "quant-labs-state.json",
  // Valuation lab (lib/valuation-lab.mjs, 2026-11-17): per-stock valuation
  // inputs with the grade and Earnings Forecast context joined in.
  "valuation-lab.json",
  // Valuation umbrella (lib/valuation-umbrella.mjs, 2026-11-30): the SEC
  // legal-reserve read and the daily log of each stock's clean, risk-weighted
  // and lifted values for the three-month check. Never served to the page.
  "valuation-umbrella.json",
  // Forward calls log (lib/forward-calls.mjs, 2026-12-22): what the site said
  // about dates ahead and how each came out. Never served to the page; the
  // Calibration lab shows the scores.
  "forward-calls.json",
  // Company credit state (lib/company-credit.mjs, 2026-12-01): every stored
  // bond-spread point, the latest bond read and the SEC term-sheet ratings.
  // The per-stock block rides the public research file; this state does not.
  "company-credit.json",
  // Filing red flags state (lib/filing-flags.mjs, 2026-12-22): what was read
  // from each company's newest 10-Q / 10-K. The per-stock block rides the
  // public research file; this state does not.
  "filing-flags-state.json",
  // tastytrade market metrics (lib/tastytrade.mjs, 2026-12-10): IV rank and
  // percentile, realized vol, IV by expiry, beta, borrow, liquidity and the
  // next report's date and time for each covered name, plus the checks
  // against our own IV history and earnings dates. Broker data: Owner only.
  "tastytrade-metrics.json",
  // Schwab market data (lib/schwab.mjs, 2026-12-13): real-time quotes for
  // the covered names, index movers and market hours. Broker data: Owner only.
  "schwab.json",
  // Strategy engines (lib/engines/, 2026-11-15): eight paper engines beside
  // Top Picks (six signal engines and, since 2026-11-17, two core engines). Their own track record (open and closed trades), the learning
  // state (outcome log, shadow trades, rule versions) and the page file.
  "engines-record.json",
  "engines-state.json",
  "engines.json",
  // The extended-hours price queue (2026-12-07, lib/webull-session.mjs):
  // the pre-market / after-hours / overnight prices the mirror read for open
  // engine share trades, waiting for the next bake to apply them.
  "engines-session.json",
  // Crowd & positioning (lib/crowd/, 2026-11-09): the Owner join of the
  // public crowd facts to open Top Picks trades, attention / short-pressure
  // ranks per name and the daily rows kept for later tests. crowd.json
  // itself (the facts) is public.
  "crowd-owner.json",
  // Prediction market odds tracker (lib/prediction/, 2026-11-15): the tests
  // linking odds moves to stock moves, the run-up watch, open-trade alerts
  // and the per-name shadow values, plus the internal price-history state.
  // The odds themselves (prediction-odds.json) are public.
  "prediction-odds-owner.json",
  "prediction-odds-state.json",
  // Kalshi's contracts on company results (lib/prediction/earnings-odds.mjs,
  // 2026-12-28): today's ladders beside analysts, and the daily history.
  "earnings-odds.json",
  "earnings-odds-state.json",
  // Wide tier (lib/wide-tier.mjs, 2026-11-19): the internal bar store (daily
  // closes and volumes for ~530 names, member list, sector profiles). The
  // page file wide-tier.json is public market data.
  "wide-tier-state.json",
  // Long history (lib/long-history.mjs, 2026-12-10): the internal store of
  // weekly closes and SEC quarters behind the long valuation ranges.
  "stock-long-history.json",
  // AI disruption tracker (lib/ai-disruption/, 2026-11-16): the Owner review
  // queue (and, from Phase 3, the scorecard), the collector's internal state
  // and the Owner's review decisions. The launch log itself
  // (ai-disruption.json) is public: facts about lab products only.
  "ai-disruption-owner.json",
  "ai-disruption-state.json",
  "ai-disruption-review.json",
  // Policy and news data (lib/policy-news/, 2026-11-19): Federal Register
  // documents tagged to covered stocks and GDELT news volume and tone per
  // stock, the data layer for the planned shock detector. Owner-only because
  // it maps documents to stocks; read only by the bake and the Owner MCP.
  "policy-news.json",
  // Alpaca data (lib/alpaca/, 2026-12-10): the state file (newest headlines,
  // market movers, corporate actions on the covered stocks) and, by the
  // isAlpacaNewsKey matcher below, the full-text news archive day files.
  // Owner-only: licensed story text and research inputs.
  "alpaca.json",
  // News events (lib/news-events.mjs, 2026-11-29): every company event the
  // per-stock read logged with the stock's later moves, and the checks of
  // that news against open Top Picks and engine trades (lib/news-positions.mjs).
  // Owner-only: the second names held trades.
  "news-events.json",
  "news-positions.json",
  // Event desk (lib/event-desk.mjs, 2026-12-03): event cards for held and
  // Top Picks names and the event journal. Owner-only.
  "event-desk.json",
  // Company storylines and the story memory behind them (lib/news-storylines.mjs,
  // lib/news-story-memory.mjs, 2026-12-22): built from the Owner news log and
  // the stored Alpaca stories. Owner-only.
  "news-storylines.json",
  "news-story-memory.json",
  // Irregularity radar (lib/irregularity-radar.mjs, 2026-12-04): stock-only
  // shocks, unusual volume and decoupled pairs linked to the Owner news
  // events. Owner-only: it quotes the Owner news log.
  "irregularity-radar.json",
  // Booms & busts (lib/history-rhymes.mjs, 2026-11-12): per-stock buildout
  // role, equity-implied (Merton) default chance and leverage flags. The case
  // studies and market-wide warning signs (history-rhymes.json) are public.
  "history-rhymes-owner.json",
  // LEAPS paper book. Written only when a LEAPS picks list exists; still never public.
  "leaps-paper.json",
  "picks-changes.json",
  "picks-roster.json",
  "grades-history.json",
  // Daily grade totals and their return comparisons require the same Owner role.
  // Owner Lab and its accumulating research state.
  "quant.json",
  "quant-history.json",
  // Retired Day Trading payloads are hard-404ed by data-response, and remain
  // private here as defense in depth for old store generations and adapters.
  ...RETIRED_KEYS,
  // Retired paper-engine names are absent from R2 but remain denylisted for a
  // fallback store or stale seed.
  "day-trades.json",
  "day-trades-history.json",
  // One shared list for the owners; public visitors use per-browser storage.
  "picks-watchlist.json",
  // The Owner's own stock watchlist, synced across devices (api/auth
  // "owner-watchlist"); public visitors keep theirs in the browser.
  "owner-watchlist.json",
  // The Owner's Top Picks market mode (api/auth "top-picks-mode",
  // lib/top-picks-mode.mjs): which sides may open new trades.
  "top-picks-mode.json",
  // The Owner controls (api/auth "owner-controls", lib/owner-controls.mjs):
  // Stop new trades, Avoid / Watch lists, catalysts, the risk dial.
  "owner-controls.json",
  // The Owner Settings page values and the last build's report of what it
  // used (lib/owner-settings.mjs).
  "owner-settings.json",
  "owner-settings-applied.json",
  // The on-demand audit report (docs/audit-pipeline.md): findings name
  // stocks, trades and files, so it is Owner-only.
  "audit-report.json",
  // The Owner's uploaded paper/real fills for the Track Record comparison.
  "picks-fills.json",
  // The Webull paper mirror's trade log (lib/webull-mirror.mjs).
  "webull-paper-ledger.json",
  // The Webull data logs and the backup report (W3, lib/webull-data/).
  // Webull's terms forbid republishing, so every one is Owner-only.
  "webull-flow.json",
  "webull-breadth.json",
  "webull-backup.json",
  "webull-backup-check.json",
  "webull-closes.json",
  // Internal pipeline caches/accounting; never browser-facing.
  "ai-usage.json",
  // Daily AI cost ledger; read only by the Owner Lab.
  "ai-cost-history.json",
  // Data source health table and its 60-day history (lib/source-health.mjs):
  // which outside feeds the bake carried forward. Operator detail, Owner-only.
  "source-health.json",
  // Retired 2026-10-19 with the AI chart-pattern read; kept private because
  // the last copy may still sit in the store.
  "chart-pattern-cache.json",
  "pick-thesis-cache.json",
  "ticker-judgment-cache.json",
  "news-source-evidence.json",
  // Corporate structure collector state (lib/corporate-structure/): the SEC
  // sweep and proxy-read cache. Its public read rides each data/<SYM>.json
  // as `corporate`; the raw cache itself is never browser-facing.
  "corporate-structure.json",
  // Backtest scorecard. LOCAL_ONLY_KEYS keeps sync from publishing it. This
  // entry still gates a stale store object, including if the rejection flag
  // below is turned off.
  AI_REJECTION_SCORECARD_KEY,
  ...(LINK_MAP_OWNER_ONLY ? ["link-map.json"] : []),
]);

// Dated AI-rejection records are Owner-only. Flip this one line to serve the
// day files and latest pointer on the public cache path. The scorecard stays
// in PREMIUM_KEYS above. The matcher lives in data-ownership.mjs.
const AI_REJECTIONS_OWNER_ONLY = true;

// Dated evidence records are Owner-only. Flip this one line to serve them
// on the public cache path (isPremiumKey false, no role claim).
const EVIDENCE_OWNER_ONLY = true;

// Legacy export name retained because the data-response boundary imports it.
// True only for Owner/internal keys; every other valid JSON key is public.
export function isPremiumKey(key) {
  if (!key || typeof key !== "string") return false;
  if (isEarningsForecastKey(key)) return true;
  if (isUnifiedSignalKey(key)) return true;
  // Top Picks run archive: always Owner-only (every candidate, contract and
  // AI verdict of a decision run). No flag can make it public.
  if (isPicksRunArchiveKey(key)) return true;
  // Alpaca news archive: full story text, always Owner-only.
  if (isAlpacaNewsKey(key)) return true;
  if (AI_REJECTIONS_OWNER_ONLY && isAiRejectionKey(key)) return true;
  if (EVIDENCE_OWNER_ONLY && isEvidenceRecordKey(key)) return true;
  return PREMIUM_KEYS.has(key);
}

export function isRetiredKey(key) {
  if (!key || typeof key !== "string") return false;
  return RETIRED_KEYS.has(key);
}

// There is no ordinary member/premium tier anymore.
const MEMBER_PREMIUM_KEYS = new Set();
const OWNER_ROLE_CLAIMS = Object.freeze(["tr", "tp"]);
const ROLE_RESTRICTED_KEYS = new Map(
  [...PREMIUM_KEYS]
    .map((key) => [key, OWNER_ROLE_CLAIMS]),
);

// Enforced in api/data on top of the private-key check.
export function isRoleRestrictedKey(key) {
  if (!key || typeof key !== "string") return false;
  if (isEarningsForecastKey(key)) return true;
  if (isUnifiedSignalKey(key)) return true;
  if (isPicksRunArchiveKey(key)) return true;
  if (isAlpacaNewsKey(key)) return true;
  if (AI_REJECTIONS_OWNER_ONLY && isAiRejectionKey(key)) return true;
  if (EVIDENCE_OWNER_ONLY && isEvidenceRecordKey(key)) return true;
  return ROLE_RESTRICTED_KEYS.has(key);
}

// Every private key requires both signed compatibility claims. The verified
// Top Picks owner role is the sole Discord entitlement and mints both.
export function roleClaimForKey(key) {
  if (!key || typeof key !== "string") return null;
  if (isEarningsForecastKey(key)) return OWNER_ROLE_CLAIMS;
  if (isUnifiedSignalKey(key)) return OWNER_ROLE_CLAIMS;
  if (isPicksRunArchiveKey(key)) return OWNER_ROLE_CLAIMS;
  if (isAlpacaNewsKey(key)) return OWNER_ROLE_CLAIMS;
  if (AI_REJECTIONS_OWNER_ONLY && isAiRejectionKey(key)) return OWNER_ROLE_CLAIMS;
  if (EVIDENCE_OWNER_ONLY && isEvidenceRecordKey(key)) return OWNER_ROLE_CLAIMS;
  return ROLE_RESTRICTED_KEYS.get(key) || null;
}

export { MEMBER_PREMIUM_KEYS, OWNER_ROLE_CLAIMS, PREMIUM_KEYS, RETIRED_KEYS, ROLE_RESTRICTED_KEYS };
