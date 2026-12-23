// THROWAWAY: do Sonnet 5.5 and 5.6 read raised / lowered guidance the same
// way? Never merged. Prints labels, counts and dollars only.
import { createInsightClient, CLAUDE_ANALYSIS_MODEL, CLAUDE_WRITEUP_MODEL } from "./insight-provider.mjs";
import { parseFoolTranscriptLinks, parseFoolTranscriptArticle, transcriptUserMessage, transcriptSummaryGenerateConfig, parseTranscriptSummaryResponse, transcriptGuidanceDirection } from "./build.mjs";
import { prepareTranscriptInput } from "../lib/transcript-input.mjs";
const N = 6, MAX_USD = 1.4, t0 = Date.now(), STOP_AT = t0 + 9 * 60_000;
const print = console.log.bind(console);
const real = process.env.DRY === "1" ? null : createInsightClient(360_000);
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const get = async (u) => { try { const r = await fetch(u, { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(20000) }); return r.ok ? r.text() : ""; } catch { return ""; } };
const calls = [];
for (const page of ["", "page/2/", "page/3/"]) {
  for (const l of parseFoolTranscriptLinks(await get("https://www.fool.com/earnings-call-transcripts/" + page))) {
    if (calls.length >= N) break;
    if (calls.some((c) => c.sym === l.sym)) continue;
    const a = parseFoolTranscriptArticle(await get(l.url), l.url);
    if (a?.text?.length > 25000) calls.push({ sym: l.sym, meta: { ...a, quarter: a.quarter || l.quarter } });
  }
}
print("calls fetched", calls.length, calls.map((c) => c.meta.text.length).join(" "));
let usd = 0;
const cfg = transcriptSummaryGenerateConfig("claude");
async function read(model, t) {
  if (!real || usd > MAX_USD || Date.now() > STOP_AT) return null;
  try {
    const out = await real.generateContent({ model, config: cfg, contents: transcriptUserMessage(t.sym, t.meta, prepareTranscriptInput(t.meta.text, 150000)) });
    usd += out.usageMetadata?.estimatedUsd || 0;
    const p = parseTranscriptSummaryResponse(out), j = p.summary || p.parsed || p;
    const rows = Array.isArray(j.guidance) ? j.guidance : [];
    const n = (w) => rows.filter((r) => w.includes(r?.change)).length;
    const label = (x) => (x && typeof x === "object" ? x.label : x) || "none";
    return { dir: transcriptGuidanceDirection(rows) || "none", rows: rows.length, up: n(["raised"]), same: n(["maintained"]), down: n(["lowered", "withdrawn"]), eps: j.epsVerdict || "none", tone: label(j.mgmtTone), fallback: out.fallbackModel ? 1 : 0 };
  } catch (e) { return { error: e.status || e.name }; }
}
const same = { "5.5 twice": 0, "5.5 and 5.6": 0, "5.6 and either 5.5": 0 };
await Promise.all(calls.map(async (t, i) => {
  await new Promise((r) => setTimeout(r, i * 4000));
  const [a, b, c] = await Promise.all([read(CLAUDE_ANALYSIS_MODEL, t), read(CLAUDE_ANALYSIS_MODEL, t), read(CLAUDE_WRITEUP_MODEL, t)]);
  print(`call ${i + 1}`, "5.5", JSON.stringify(a), "| 5.5 again", JSON.stringify(b), "| 5.6", JSON.stringify(c));
  if (a?.dir && b?.dir && a.dir === b.dir) same["5.5 twice"]++;
  if (a?.dir && c?.dir && a.dir === c.dir) same["5.5 and 5.6"]++;
  if (c?.dir && (a?.dir === c.dir || b?.dir === c.dir)) same["5.6 and either 5.5"]++;
}));
print("SAME GUIDANCE", JSON.stringify(same), "of", calls.length);
print("TOTAL $" + usd.toFixed(4), "seconds", Math.round((Date.now() - t0) / 1000));
process.exit(0);
