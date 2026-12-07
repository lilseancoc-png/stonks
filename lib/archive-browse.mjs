// Turns the dated archive (lib/data-archive.mjs) into files a person can open
// on the Mac: one CSV per kind per day (Numbers, Excel or any text editor)
// and one index.html that lists every day of every kind with counts, sizes
// and links, light and dark, readable from file:// with no server.
// Used by scripts/archive-export.mjs (2026-12-04). Pure: strings in, strings out.

import { SOURCE_KEYS } from "./site-catalog/feature-sources.mjs";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// RFC 4180: quote a field holding a comma, quote or line break; double quotes.
// Numbers are written as they are (no thousands separators, no rounding), so
// a figure in the CSV is the stored figure.
export function csvField(v) {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "true" : "false";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export const csvLine = (cells) => cells.map(csvField).join(",");
export function toCsv(header, rows) {
  return [csvLine(header), ...rows.map(csvLine)].join("\n") + "\n";
}

const isoDay = (sec) => (Number.isFinite(Number(sec)) ? new Date(Number(sec) * 1000).toISOString().slice(0, 10) : "");
const FLOW_FIRST = ["scannedAt", "symbol", "side", "strike", "expSec"];
const CHAIN_HEADER = ["symbol", "spot", "quote_as_of", "expiry", "type", "strike", "bid", "ask", "last", "iv", "open_interest", "volume"];
function chainRows(symbols) {
  const rows = [];
  for (const s of Object.values(symbols || {})) {
    for (const exp of s.expirations || Object.keys(s.chains || {})) {
      const ch = s.chains?.[exp] || {};
      for (const [type, list] of [["call", ch.c], ["put", ch.p]]) for (const k of list || []) rows.push([s.symbol, s.spot, s.quoteAsOf, isoDay(exp), type, k.s, k.b, k.a, k.l, k.iv, k.oi, k.v]);
    }
  }
  return rows;
}
// "1530" for a build at 15:30 ET (no calendar import: fixed US Eastern rules).
function etStamp(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "build";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t)?.value || "00";
  return get("hour") + get("minute");
}

// One archive day -> [{ name, csv, rows }]. Unknown kinds give nothing.
export function archiveDayCsv(day) {
  if (!day || typeof day !== "object") return [];
  const kind = day.kind;
  if (kind === "grades" || kind === "unified-signal") {
    const cols = Array.isArray(day.columns) ? day.columns : [];
    const rows = [];
    for (const run of day.runs || []) for (const r of run.rows || []) rows.push([run.at, ...r]);
    return [{ name: kind, csv: toCsv(["build_at", ...cols], rows), rows: rows.length }];
  }
  if (kind === "flow") {
    const entries = Array.isArray(day.entries) ? day.entries : [];
    const keys = [...FLOW_FIRST];
    for (const e of entries) for (const [k, v] of Object.entries(e || {})) if (!keys.includes(k) && (v == null || typeof v !== "object")) keys.push(k);
    const rows = entries.map((e) => keys.map((k) => (k === "expSec" ? isoDay(e?.[k]) || e?.[k] : e?.[k])));
    return [{ name: "flow", csv: toCsv(keys.map((k) => (k === "expSec" ? "expiry" : k)), rows), rows: rows.length }];
  }
  if (kind === "news") {
    const reads = Array.isArray(day.reads) ? day.reads : [];
    const readRows = reads.map((x) => [x.symbol, x.at, x.sentiment, x.stale, x.fallback, (x.headlines || []).length, x.paragraph]);
    const heads = [];
    for (const x of reads) for (const h of x.headlines || []) heads.push([x.symbol, x.at, h.publishedAt, h.publisher, h.title, h.kind, h.link]);
    return [
      { name: "news-reads", csv: toCsv(["symbol", "read_at", "sentiment", "stale", "fallback", "headlines", "paragraph"], readRows), rows: readRows.length },
      { name: "news-headlines", csv: toCsv(["symbol", "read_at", "published_at", "publisher", "title", "kind", "link"], heads), rows: heads.length },
    ];
  }
  if (kind === "chains") {
    const rows = chainRows(day.symbols);
    return [{ name: "chains", csv: toCsv(CHAIN_HEADER, rows), rows: rows.length }];
  }
  if (kind === "chains-intraday") {
    // One CSV per build (HHMM ET), each about the size of the close's.
    return (Array.isArray(day.runs) ? day.runs : []).map((run) => {
      const rows = chainRows(run.symbols);
      return { name: `chains-${etStamp(run.at)}`, csv: toCsv(["build_at", ...CHAIN_HEADER], rows.map((x) => [run.at, ...x])), rows: rows.length };
    });
  }
  if (kind === "site" || kind === "stocks") {
    // One row per file the day names: saved in this file, or the same bytes
    // as the copy kept on an earlier day, or gone from the site that day.
    const rows = [];
    const sizes = day.sizes || {};
    for (const key of Object.keys(day.sha || {}).sort()) {
      const saved = day.files && Object.prototype.hasOwnProperty.call(day.files, key);
      rows.push([key, saved ? "saved" : "same", saved ? day.date : day.same?.[key] || "", sizes[key] ?? "", pageOf(key)]);
    }
    for (const key of day.removed || []) rows.push([key, "removed", "", "", pageOf(key)]);
    return [{ name: kind + "-files", csv: toCsv(["file", "state", "copy_kept_on", "bytes", "page"], rows), rows: rows.length }];
  }
  if (kind === "runs") {
    const runs = Array.isArray(day.runs) ? day.runs : [];
    const own = (r, key) => (r.files && Object.prototype.hasOwnProperty.call(r.files, key) ? r.files[key] : undefined);
    const picks = [], checks = [], files = [];
    for (const r of runs) {
      for (const key of Object.keys(r.sha || {}).sort()) files.push([r.at, key, own(r, key) !== undefined ? "saved" : "same", r.same?.[key] || ""]);
      const p = own(r, "picks.json");
      for (const x of Array.isArray(p?.picks) ? p.picks : []) {
        const c = x.contract || {};
        picks.push([r.at, p.builtAtIso || p.generatedAt || "", x.symbol, x.side, x.group, x.classification, x.total, x.conviction, x.recommendation?.tier, x.finalGrade?.tier, x.finalGrade?.score,
          x.entry?.now, x.entry?.signal, x.entry?.trigger, c.structure, c.optionType, c.longStrike ?? c.strike, c.shortStrike, c.expiry, c.dte, c.mid, c.maxLoss, c.maxProfit, c.pop, x.spot]);
      }
      const e = own(r, "engines.json");
      const rowsBy = e?.checks?.rows && typeof e.checks.rows === "object" ? e.checks.rows : {};
      for (const sym of Object.keys(rowsBy).sort()) for (const c of Array.isArray(rowsBy[sym]) ? rowsBy[sym] : []) checks.push([r.at, e.checks.iso || "", sym, c.engine, c.setup, c.side, c.score, c.taken, c.why]);
    }
    const out = [{ name: "runs-files", csv: toCsv(["build_at", "file", "state", "same_as_build"], files), rows: files.length }];
    if (picks.length) out.push({ name: "top-picks", csv: toCsv(["build_at", "picks_built_at", "symbol", "side", "group", "classification", "total", "conviction", "tier", "final_grade", "final_score", "buy_now", "entry_signal", "entry_trigger", "structure", "option_type", "strike", "short_strike", "expiry", "dte", "mid", "max_loss", "max_profit", "chance_of_profit", "spot"], picks), rows: picks.length });
    if (checks.length) out.push({ name: "engine-checks", csv: toCsv(["build_at", "checked_at", "symbol", "engine", "setup", "side", "score", "taken", "why"], checks), rows: checks.length });
    return out;
  }
  return [];
}

// Which page a stored file backs (feature id), for the file lists.
const PAGE_OF = new Map(Object.entries(SOURCE_KEYS).map(([page, key]) => [key, page]));
function pageOf(key) {
  if (PAGE_OF.has(key)) return PAGE_OF.get(key);
  if (String(key).startsWith("_stonks/sports/")) return "sports (private record)";
  if (String(key).startsWith("_stonks/")) return "private record";
  if (/^[A-Z][A-Z0-9.]{0,9}\.json$/.test(key) || /^(iv-history|fundamentals-history)\//.test(key) || /^transcript-/.test(key)) return "stock";
  return "";
}

const LABELS = { site: "Every page's data, end of day", stocks: "Every stock's data, end of day", runs: "Decisions at each build", flow: "Unusual options flags", grades: "Grades, every build", news: "News reads and headlines", chains: "Option chains at the close", "chains-intraday": "Option chains during the day, every build", "unified-signal": "Unified Signal decisions", backups: "Owner records (daily backup)", raw: "Other private records" };
const NOTES = {
  site: "Each day names every data file behind every page. A file is saved on the days it changed; on other days it reads \"same\" with the day that holds its copy. Rebuild any whole day with the open command below.",
  stocks: "Each stock's page data (without option chains, which are under Option chains), IV history, fundamentals history and call brief, the same way.",
  "chains-intraday": "Every contract of every name at each build during the session (10:00, 11:00, 13:30, 15:30 ET), one CSV per build. The close is under Option chains at the close.",
  runs: "Top Picks, the engines (every scored row and why it was or was not taken) and the desks at each build of the day. The CSVs list the picks and the engine checks build by build.",
  backups: "One bundle a day of the records that exist only once (Owner files, Webull logs, Sports journal, track records).",
};

function fmtBytes(n) {
  const b = Number(n) || 0;
  return b >= 1073741824 ? (b / 1073741824).toFixed(2) + " GB" : b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : b >= 1024 ? Math.round(b / 1024) + " KB" : b + " B";
}
const fmtInt = (n) => Number(n || 0).toLocaleString("en-US");

// manifest: { updatedAtIso, days: [{ kind, date, bytes, rows, csv: [relative paths], gz: relative path }], raw: { objects, bytes }, drive: { copiedAtIso, target } | null }
export function browseIndexHtml(manifest) {
  const days = Array.isArray(manifest?.days) ? manifest.days : [];
  const kinds = [...new Set(days.map((d) => d.kind))].sort((a, b) => Object.keys(LABELS).indexOf(a) - Object.keys(LABELS).indexOf(b));
  const total = days.reduce((a, d) => a + (Number(d.bytes) || 0), 0) + (Number(manifest?.raw?.bytes) || 0);
  const cards = kinds.map((k) => {
    const list = days.filter((d) => d.kind === k).sort((a, b) => b.date.localeCompare(a.date));
    const bytes = list.reduce((a, d) => a + (Number(d.bytes) || 0), 0);
    return `<div class="card"><div class="k">${esc(LABELS[k] || k)}</div><div class="v">${fmtInt(list.length)} days</div><div class="s">${esc(list.at(-1)?.date || "")} to ${esc(list[0]?.date || "")} · ${fmtBytes(bytes)}</div></div>`;
  }).join("");
  const sections = kinds.map((k) => {
    const list = days.filter((d) => d.kind === k).sort((a, b) => b.date.localeCompare(a.date));
    const rows = list.map((d) => `<tr><td>${esc(d.date)}</td><td class="num">${d.rows == null ? "—" : fmtInt(d.rows)}</td><td class="num">${fmtBytes(d.bytes)}</td><td>${(d.csv || []).map((p) => `<a href="${esc(p)}">${esc(p.split("/").pop())}</a>`).join(" · ") || "—"}</td><td><a href="${esc(d.gz)}">gz</a></td></tr>`).join("");
    const note = NOTES[k] ? `<p class="muted">${esc(NOTES[k])}</p>` : "";
    return `<details${k === kinds[0] ? " open" : ""}><summary>${esc(LABELS[k] || k)} <span class="muted">${fmtInt(list.length)} days</span></summary>${note}<div class="scroll"><table><thead><tr><th>Day (ET)</th><th class="num">${k === "site" || k === "stocks" ? "Files" : "Rows"}</th><th class="num">Size</th><th>Open in Numbers or Excel</th><th>Original</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
  }).join("");
  const drive = manifest?.drive?.copiedAtIso ? `Last copied to a drive ${esc(manifest.drive.copiedAtIso.slice(0, 16).replace("T", " "))} UTC.` : "Not copied to a drive yet.";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mingstreet archive</title>
<style>
:root{--bg:#f7f7f5;--card:#fff;--text:#1d1d1f;--muted:#6b6b70;--line:#e3e3e0;--accent:#2f6fde}
@media (prefers-color-scheme:dark){:root{--bg:#121214;--card:#1c1c1f;--text:#ececee;--muted:#9a9aa2;--line:#2c2c31;--accent:#7aa7ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:24px 16px}
main{max-width:1080px;margin:0 auto}h1{font-size:24px;margin:0 0 4px}.muted{color:var(--muted);font-weight:400}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:18px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px}.k{color:var(--muted);font-size:13px}.v{font-size:22px;font-weight:600;font-variant-numeric:tabular-nums}.s{color:var(--muted);font-size:12px}
details{background:var(--card);border:1px solid var(--line);border-radius:12px;margin:10px 0;padding:8px 14px}summary{cursor:pointer;font-weight:600;padding:4px 0}
.scroll{overflow-x:auto;max-height:480px}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap}th{position:sticky;top:0;background:var(--card);font-size:13px;color:var(--muted)}.num{text-align:right}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}code{font-size:13px;overflow-wrap:anywhere}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}footer{color:var(--muted);font-size:13px;margin-top:20px}
</style></head><body><main>
<h1>Mingstreet archive</h1><p class="muted">Updated ${esc(String(manifest?.updatedAtIso || "").slice(0, 16).replace("T", " "))} UTC · ${fmtBytes(total)} on this Mac · ${drive}</p>
<div class="cards">${cards}<div class="card"><div class="k">${esc(LABELS.raw)}</div><div class="v">${fmtInt(manifest?.raw?.objects)} files</div><div class="s">${fmtBytes(manifest?.raw?.bytes)} · sports, Webull data, records</div></div></div>
${sections || '<p class="muted">Nothing copied yet. Run the copy command once the read-only key is set up.</p>'}
<details open><summary>Open a whole day</summary><p>Every file the site had on a day, as it was, in readable JSON: <code>node scripts/archive-open.mjs --date=YYYY-MM-DD</code> (from the repo folder). It writes <code>open/&lt;date&gt;/site/</code>, <code>open/&lt;date&gt;/stocks/</code> and <code>open/&lt;date&gt;/runs/&lt;time&gt;/</code> here. Add <code>--kind=runs</code> for one kind, <code>--key=picks.json</code> for one file, <code>--drive="/Volumes/YOUR DRIVE/Mingstreet-archive"</code> when older days are only on the drive.</p></details>
${manifest?.receipt?.text ? `<details><summary>Receipt for the site <span class="muted">${esc(String(manifest.receipt.atIso || "").slice(0, 16).replace("T", " "))} UTC</span></summary><p class="muted">Paste this on the site's Data archive page (Owner · Admin). The site clears its copy of each file listed once that day is a week old and its bytes match. Also saved as receipt.txt.</p><pre>${esc(manifest.receipt.text)}</pre></details>` : ""}
<footer>Every CSV is the stored figure, unrounded. Files written once and never changed (Top Picks run archives, evidence days, Unified Signal snapshots, Earnings Forecast sources) are under site/current/ and are never removed from this Mac by the copy. Days are Eastern Time trading days. The originals (.json.gz) are the exact objects from the private store; raw/ holds every other private record under its store path. Checksums: manifest.json.</footer>
</main></body></html>
`;
}
