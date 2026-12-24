// Live endpoint probes for the Update Checker (2026-11-20).
//
// Why: the MCP server, its server card and the AI-disruption review endpoint
// crashed on load on Vercel from #840 (2026-11-16) to 2026-11-20 and nothing
// noticed, because every check read workflow runs and stored files, never the
// deployed functions themselves. These probes ask the live site a few
// signed-out questions every scan and flag any answer of 500 or worse, or
// Vercel's 402 for a paused site (lib/update-checker-alarm.mjs turns two of
// those in a row into a red Update checker run).
//
// Read-only and cheap: GET only, no cookies, no tokens, no AI, no provider
// call (no quote or chain endpoints, which would call Yahoo). A signed-out
// request to an Owner endpoint should get 401; a crash gets 500.
//
// How often (2026-12-24, the free plan's server time): the home page is a
// static file, costs no server time, and a paused project answers 402 there
// too, so it is asked every hour. The rows marked `wakes` start a function, so
// they are asked every FUNCTION_PROBE_EVERY_MS; between asks the last row is
// kept (`carried`, with its own checkedAt). A row that was not "up" is asked
// again at the next hourly check, so a fault is still confirmed within an hour.
export const SITE_ORIGIN = "https://mingstreet.app";
export const ENDPOINT_PROBES = Object.freeze([
  { id: "home", label: "Home page", path: "/", expect: "page" },
  { id: "mcp-card", label: "MCP server card", path: "/.well-known/mcp.json", expect: "json", wakes: true },
  { id: "mcp", label: "MCP server", path: "/mcp", expect: "up", wakes: true },
  { id: "mcp-sports", label: "MCP Sports server", path: "/mcp/sports", expect: "up", wakes: true },
  { id: "mcp-oauth", label: "MCP sign-in metadata", path: "/.well-known/oauth-authorization-server", expect: "json", wakes: true },
  { id: "owner-session", label: "Owner sign-in check", path: "/api/auth/me", expect: "up", wakes: true },
  { id: "owner-data", label: "Owner data reader", path: "/api/data/manifest.json", expect: "up", wakes: true },
]);
const TIMEOUT_MS = 15000;
// Ten minutes of slack: the hourly runs drift, and a check that finds the rows
// a few minutes short of three hours must not leave them for a fourth.
export const FUNCTION_PROBE_EVERY_MS = 3 * 60 * 60000 - 10 * 60000;

// One probe's verdict from its HTTP status and body. "down" = the function
// answered with an error (500+) or an unreadable body where JSON is the
// contract; "unreachable" = no answer at all (network, timeout), which the
// overall status does not escalate on its own, since a runner's network blip
// is not a site fault.
export function judgeProbe(probe, httpStatus, bodyText) {
  if (!Number.isFinite(httpStatus)) return { status: "unreachable", detail: "No answer from the site." };
  // 402 is how Vercel answers every path of a paused project
  // (DEPLOYMENT_DISABLED, 2026-12-17). Before 2026-12-22 the "up" probes
  // counted it as healthy, like a signed-out 401.
  if (httpStatus === 402) return { status: "down", detail: "HTTP 402 (Vercel paused the site)." };
  if (httpStatus >= 500) {
    const crash = /FUNCTION_INVOCATION_FAILED/.test(String(bodyText || ""));
    return { status: "down", detail: `HTTP ${httpStatus}${crash ? " (the function crashed on Vercel)" : ""}.` };
  }
  if (probe.expect === "json") {
    if (httpStatus !== 200) return { status: "down", detail: `HTTP ${httpStatus}; expected 200 with JSON.` };
    try { JSON.parse(String(bodyText || "")); } catch { return { status: "down", detail: "HTTP 200 but the body is not JSON." }; }
  }
  if (probe.expect === "page" && httpStatus !== 200) return { status: "down", detail: `HTTP ${httpStatus}; expected 200.` };
  return { status: "up", detail: `HTTP ${httpStatus}.` };
}

// `previous` = the last report's endpoints: its function rows are kept while
// they are fresh. Without it (the audit, a run started by hand) all are asked.
export async function probeEndpoints({ fetchImpl = fetch, origin = SITE_ORIGIN, now = () => new Date().toISOString(), probes = ENDPOINT_PROBES, previous = null } = {}) {
  const rows = [], at = now();
  const kept = new Map((Array.isArray(previous?.rows) ? previous.rows : []).map((r) => [r?.id, r]));
  for (const probe of probes) {
    const last = kept.get(probe.id), lastAt = last?.checkedAt || previous?.checkedAt;
    const age = Date.parse(at) - Date.parse(lastAt);
    // Home not answering: ask everything, so the report shows the whole outage.
    const homeOk = !rows.some((r) => r.id === "home" && r.status !== "up");
    if (probe.wakes && homeOk && last?.status === "up" && last.path === probe.path && age >= 0 && age < FUNCTION_PROBE_EVERY_MS) {
      rows.push({ ...last, checkedAt: lastAt, carried: true });
      continue;
    }
    const started = Date.now();
    let httpStatus = NaN, body = "";
    try {
      const res = await fetchImpl(origin + probe.path, { method: "GET", redirect: "manual", headers: { accept: probe.expect === "json" ? "application/json" : "*/*", "user-agent": "stonks-update-checker" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      httpStatus = Number(res?.status);
      try { body = typeof res?.text === "function" ? (await res.text()).slice(0, 4096) : ""; } catch { body = ""; }
    } catch { httpStatus = NaN; }
    const verdict = judgeProbe(probe, httpStatus, body);
    rows.push({ id: probe.id, label: probe.label, path: probe.path, httpStatus: Number.isFinite(httpStatus) ? httpStatus : null, ms: Date.now() - started, checkedAt: at, ...verdict });
  }
  return { checkedAt: at, origin, rows, down: rows.filter((r) => r.status === "down").length, unreachable: rows.filter((r) => r.status === "unreachable").length };
}

// The rows that should turn the monitor red: answered with an error.
export function downEndpoints(endpoints) {
  return Array.isArray(endpoints?.rows) ? endpoints.rows.filter((r) => r && r.status === "down") : [];
}
