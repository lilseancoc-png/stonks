// Build logs are public: anyone can open a GitHub Actions run of this
// repository. The site never shows a pick, an engine trade, a grade, a market
// theme's long and short lists or a stock's news tone to a signed-out visitor,
// so no log line may either (2026-12-23, build 42 of the research list).
//
// The lines themselves print counts. This guard is the second line behind
// them: on a public log, a line that says something Owner-only and names a
// stock is printed with the name taken out. It catches a line added later, or
// an error text that carries a trade's id. On the Owner's own machine nothing
// is changed. Pure except guardPublicLog, which wraps the given console.

// What makes a line that names a stock Owner-only.
const OWNER_ONLY = [
  /\b(?:longs?|shorts?)\s*[=:]/i,
  /\b(?:bullish|bearish)\b/i,
  /\b(?:top|open|stock)[ -]picks?\b/i,
  /\bpicks?[ -](?:thesis|accuracy|book|record)\b/i,
  /\[(?:engines|levetf|rotation|stocks|leaps|picks|webull|self-loop)\]/i,
  /\bLEAPS\b/i,
  /\b(?:storyline|narrative)/i,
  /\bfundamentals\b.{0,3}\b(?:strong|mixed|weak)\b/i,
  /\b(?:conviction|our grade|DCA dial)\b/i,
];
// AI calls made only for some stocks because of an Owner-only read. Every
// other per-stock call runs for every covered stock and says nothing.
const OWNER_AI_CALLS = new Set(["pick-thesis", "pick-thesis-research", "storyline-read"]);
// Written like a symbol, almost never meant as one.
const NOT_NAMES = new Set(["A", "I", "ET", "PM", "AM", "IT", "ALL", "AI"]);
export const HIDDEN_NAME = "(name hidden)";

export function publicLogOn(env = process.env) { return env?.GITHUB_ACTIONS === "true"; }
export function aiCallNamesStock(callType) { return !OWNER_AI_CALLS.has(callType); }

// The line as it may stand in a public log. `names`: a Set of symbols.
export function publicLogLine(line, names) {
  const text = String(line);
  if (!names?.size || !OWNER_ONLY.some((re) => re.test(text))) return text;
  return text.replace(/(?<![A-Za-z0-9_.$])[A-Z][A-Z0-9]{0,5}(?:[.-][A-Z])?(?![A-Za-z0-9_])/g, (w) => {
    const base = names.has(w) ? w : w.split(/[.-]/)[0]; // "NVDA-C" in a trade's id
    return names.has(base) && !NOT_NAMES.has(base) ? HIDDEN_NAME : w;
  });
}

// Wraps log, info, warn and error of `out`. Returns { hidden(), restore() }.
export function guardPublicLog(symbols, { env = process.env, out = console } = {}) {
  const names = new Set([...(symbols || [])].filter(Boolean));
  let hidden = 0;
  const before = {};
  if (publicLogOn(env)) {
    for (const k of ["log", "info", "warn", "error"]) {
      before[k] = out[k];
      out[k] = (...args) => before[k].apply(out, args.map((a) => {
        if (typeof a !== "string" && !(a instanceof Error)) return a;
        const was = typeof a === "string" ? a : a.stack || String(a), now = publicLogLine(was, names);
        if (now === was) return a;
        hidden++;
        return now;
      }));
    }
  }
  return { hidden: () => hidden, restore: () => { for (const k of Object.keys(before)) out[k] = before[k]; } };
}
