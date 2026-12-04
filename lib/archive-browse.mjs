// Turns the dated archive (lib/data-archive.mjs) into files a person can open
// on the Mac: one CSV per kind per day (Numbers, Excel or any text editor)
// and one index.html that lists every day of every kind with counts, sizes
// and links, light and dark, readable from file:// with no server.
// Used by scripts/archive-export.mjs (2026-12-04). Pure: strings in, strings out.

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
    const rows = [];
    for (const s of Object.values(day.symbols || {})) {
      for (const exp of s.expirations || Object.keys(s.chains || {})) {
        const ch = s.chains?.[exp] || {};
        for (const [type, list] of [["call", ch.c], ["put", ch.p]]) for (const k of list || []) rows.push([s.symbol, s.spot, s.quoteAsOf, isoDay(exp), type, k.s, k.b, k.a, k.l, k.iv, k.oi, k.v]);
      }
    }
    return [{ name: "chains", csv: toCsv(["symbol", "spot", "quote_as_of", "expiry", "type", "strike", "bid", "ask", "last", "iv", "open_interest", "volume"], rows), rows: rows.length }];
  }
  return [];
}

const LABELS = { flow: "Unusual options flags", grades: "Grades, every build", news: "News reads and headlines", chains: "Option chains at the close", "unified-signal": "Unified Signal decisions", backups: "Owner records (daily backup)", raw: "Other private records" };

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
    return `<details${k === kinds[0] ? " open" : ""}><summary>${esc(LABELS[k] || k)} <span class="muted">${fmtInt(list.length)} days</span></summary><div class="scroll"><table><thead><tr><th>Day (ET)</th><th class="num">Rows</th><th class="num">Size</th><th>Open in Numbers or Excel</th><th>Original</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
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
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}footer{color:var(--muted);font-size:13px;margin-top:20px}
</style></head><body><main>
<h1>Mingstreet archive</h1><p class="muted">Updated ${esc(String(manifest?.updatedAtIso || "").slice(0, 16).replace("T", " "))} UTC · ${fmtBytes(total)} on this Mac · ${drive}</p>
<div class="cards">${cards}<div class="card"><div class="k">${esc(LABELS.raw)}</div><div class="v">${fmtInt(manifest?.raw?.objects)} files</div><div class="s">${fmtBytes(manifest?.raw?.bytes)} · sports, Webull data, records</div></div></div>
${sections || '<p class="muted">Nothing copied yet. Run the copy command once the read-only key is set up.</p>'}
<footer>Every CSV is the stored figure, unrounded. Days are Eastern Time trading days. The originals (.json.gz) are the exact objects from the private store; raw/ holds every other private record under its store path. Checksums: manifest.json.</footer>
</main></body></html>
`;
}
