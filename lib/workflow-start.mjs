// Start another GitHub workflow, and ask again when GitHub fails (2026-12-31).
//
// That morning the engines clock asked GitHub to start the 6:30 AM ET Webull
// price pass, GitHub answered HTTP 500 and nobody asked twice, so the pass
// never ran. A 5xx or no answer at all is asked again, up to three times in
// about a minute. A refusal (4xx) is final: asking again cannot change it.
//
// A failed answer can still have started the run, so every repeat first looks
// for one: the workflow's own runs, read both ways GitHub lists them (its
// filtered list has left out runs before, 2026-12-30). A run found counts as
// started. When a list cannot be read the start is asked for again, except
// with `once`, for work a second run would repeat (an engine build): that
// waits for both lists to say no.
//
// No AI, no market data. The log holds workflow names and HTTP statuses only.

export const START_WAITS_MS = Object.freeze([15000, 45000]);
// GitHub's clock and the runner's may differ by a moment.
const CLOCK_SLACK_MS = 10000;
const LIST_SIZE = 30;

const oneLine = (v) => String(v?.message || v || "").split("\n")[0].slice(0, 160);

// Did a run of this workflow start since `sinceMs`? A title, when the workflow
// shows one, makes the match exact.
export function startedSince(runs, sinceMs, title = null) {
  return (Array.isArray(runs) ? runs : []).some((r) => r?.event === "workflow_dispatch"
    && Date.parse(r.created_at) >= sinceMs - CLOCK_SLACK_MS
    && (!title || r.display_title === title));
}

// Resolves to { ok, asks, found }: found = a failed answer had started the run.
export async function startWorkflow({
  repo, token, workflow, ref = "main", inputs = {}, title = null, once = false,
  api = "https://api.github.com", label = "Workflow start", waitsMs = START_WAITS_MS,
  fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, log = console.log,
}) {
  const base = `${api}/repos/${repo}/actions/workflows/${workflow}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  const since = now();

  // "started", "refused" (final) or "failed" (may be asked again).
  const ask = async () => {
    try {
      const res = await fetchImpl(`${base}/dispatches`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ref, inputs }),
        signal: AbortSignal.timeout(30000),
      });
      const why = res.ok ? "" : ` (${oneLine(await res.text().catch(() => ""))})`;
      log(`${label}: dispatched ${workflow} — HTTP ${res.status}${why}`);
      return res.ok ? "started" : res.status >= 500 ? "failed" : "refused";
    } catch (err) {
      log(`${label}: no answer when starting ${workflow} — ${oneLine(err)}`);
      return "failed";
    }
  };
  // true = a run is there, false = both lists say no, null = not known.
  const look = async () => {
    const lists = await Promise.all([`?event=workflow_dispatch&per_page=${LIST_SIZE}`, `?per_page=${LIST_SIZE}`].map(async (q) => {
      try {
        const res = await fetchImpl(`${base}/runs${q}`, { headers, signal: AbortSignal.timeout(20000) });
        const runs = res.ok ? (await res.json())?.workflow_runs : null;
        return Array.isArray(runs) ? runs : null;
      } catch { return null; }
    }));
    if (lists.some((runs) => startedSince(runs, since, title))) return true;
    return lists.includes(null) ? null : false;
  };

  let asks = 1;
  let state = await ask();
  for (const wait of waitsMs) {
    if (state !== "failed") break;
    await sleep(wait);
    const seen = await look();
    if (seen) {
      log(`${label}: ${workflow} did start; not asked again.`);
      return { ok: true, asks, found: true };
    }
    if (seen === null && once) {
      log(`${label}: GitHub's list of ${workflow} runs can't be read, so it is not asked again yet.`);
      continue;
    }
    asks += 1;
    state = await ask();
  }
  if (state !== "started") log(`::warning::${label}: ${workflow} was not started (asked ${asks} time${asks === 1 ? "" : "s"}).`);
  return { ok: state === "started", asks, found: false };
}
