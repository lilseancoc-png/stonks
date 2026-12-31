// Folds parsed Section 16 filings into one record per insider at one company:
// current role, each holding line (direct, or through a trust, spouse, fund…)
// at its latest reported amount, and the newest transactions. Filings may be
// read in any order: a line only changes when a newer filing reports it.
import { shareClassOf, officerTitle } from './forms.mjs';

const TX_KEEP = 15;

// An indirect line is one holding (a trust, a spouse, a fund). Filers often
// write only "See Footnote" as the nature, with the holder named in the
// footnote, so a bare footnote reference keys on the footnote's text (minus
// numbers, which change from filing to filing). Otherwise every trust of a
// filer like Henry Samueli collapses into one line and his stake reads a
// fraction of what it is.
const plainKey = (s) => String(s || '').toLowerCase().replace(/\(\s*\d+\s*\)/g, ' ').replace(/\d[\d,.]*/g, ' ').replace(/[^a-z]+/g, ' ').trim();
const namedNature = (nature) => String(nature || '').replace(/see footnotes?.*$/i, '');
// A named nature ("By Trust", "By Spouse") keys on its words and numbers, so
// the same holding with and without a footnote is one line, not two, and "By
// Limited Liability Company 1" to "6" or "By GRAT 25-1" and "26-3" are
// separate holdings (since 2026-12-29: until then the numbers were dropped
// and only the last of them was kept, 30.0 of Jensen Huang's 133.3 million
// shares in six companies). "(1)" alone is a footnote mark, not a number.
function natureKey(nature, note) {
  const words = plainKey(namedNature(nature));
  if (!words) return 'fn ' + plainKey(note).slice(0, 80);
  return namedNature(nature).toLowerCase().replace(/\(\s*\d+\s*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 120);
}
const keyOf = (title, di, nature, note) => `${shareClassOf(title)}|${di === 'I' ? 'I' : 'D'}|${di === 'I' ? natureKey(nature, note) : ''}`;
export function lineKey(row) {
  return keyOf(row.title, row.di, row.nature, row.natureNote);
}
// The holdings one numbered (or dated) name belongs to: the words without the
// numbers. A filing lists every holding of the class, so the newest filing
// that names one of them names them all: a GRAT that has ended is not in it.
function familyOf(cls, di, nature, note) {
  const words = di === 'I' ? plainKey(namedNature(nature)) : '';
  return `${cls}|${di === 'I' ? 'I' : 'D'}|${words || (di === 'I' ? 'fn ' + plainKey(note).slice(0, 80) : '')}`;
}
const isAmendment = (form) => /\/A$/i.test(String(form || ''));

// Lines saved before 2026-12-29 sit under keys without numbers. Give each its
// new key, and list the filings whose other numbered lines were dropped, so
// the collector reads those once more (named indirect holdings only, the
// numbered ones first).
export const LINES_VERSION = 2;
export function upgradeLines(company) {
  if (!company || company.linesV === LINES_VERSION) return 0;
  let queued = 0;
  for (const rec of Object.values(company.owners || {})) {
    const lines = {}, again = new Map();
    for (const l of Object.values(rec.lines || {})) {
      lines[keyOf(l.title, l.di, l.nature, l.note)] = l;
      if (l.di !== 'I' || !l.acc || !plainKey(namedNature(l.nature))) continue;
      const numbered = /\d/.test(namedNature(l.nature).replace(/\(\s*\d+\s*\)/g, ' ').replace(/401\s*\(?k\)?/ig, ' '));
      again.set(l.acc, { acc: l.acc, filed: l.filed, numbered: numbered || !!again.get(l.acc)?.numbered });
    }
    if (rec.lines) rec.lines = lines;
    if (again.size) { rec.again = [...again.values()]; queued += again.size; }
  }
  company.linesV = LINES_VERSION;
  return queued;
}

// meta: { acc, filed (YYYY-MM-DD), form, url }; `linesOnly` reads a filing
// again for its holding lines and leaves roles, dates and trades as they are.
export function foldFiling(company, parsed, meta) {
  if (!parsed || !Array.isArray(parsed.owners) || !parsed.owners.length) return [];
  company.owners ||= {};
  const touched = [];
  parsed.owners.forEach((o, idx) => {
    if (!o.cik) return;
    const rec = company.owners[o.cik] ||= { cik: o.cik, sec: o.name, lines: {}, tx: [], filings: 0 };
    if (meta.linesOnly) { if (idx === 0) foldLines(rec, parsed, meta); return; }
    rec.filings = (rec.filings || 0) + 1;
    if (o.name) rec.sec = rec.sec || o.name;
    // The role on the newest filing is the current one.
    if (!rec.rolesFiled || meta.filed >= rec.rolesFiled) {
      rec.roles = { director: !!o.director, officer: !!o.officer, title: officerTitle(o.title, parsed.remarks), tenPct: !!o.tenPct, other: !!o.other, otherText: o.otherText || null };
      rec.rolesFiled = meta.filed;
      if (o.name) rec.sec = o.name;
    }
    if (!rec.first || meta.filed < rec.first) rec.first = meta.filed;
    if (!rec.last || meta.filed > rec.last) { rec.last = meta.filed; rec.lastAcc = meta.acc; rec.lastUrl = meta.url || null; rec.lastForm = meta.form || parsed.form || null; }
    if (/^3/.test(String(meta.form || parsed.form || '')) && (!rec.form3 || meta.filed < rec.form3)) rec.form3 = meta.filed;
    if (parsed.owners.length > 1) rec.joint = parsed.owners.filter((x) => x.cik !== o.cik).map((x) => x.name).filter(Boolean).slice(0, 4);
    touched.push(o.cik);
    // Joint filings report one set of shares; it belongs to the first filer.
    if (idx !== 0) return;
    foldLines(rec, parsed, meta);
    const seen = new Set(rec.tx.map((t) => t.acc + '#' + t.i));
    parsed.rows.forEach((row, i) => {
      if (row.kind !== 'tx' || !row.code || seen.has(meta.acc + '#' + i)) return;
      rec.tx.push({ acc: meta.acc, i, date: row.date || meta.filed, code: row.code, shares: row.shares, price: row.price, ad: row.ad, post: row.post, title: row.title, di: row.di });
    });
    rec.tx.sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.i - a.i);
    rec.tx = rec.tx.slice(0, TX_KEEP);
  });
  return touched;
}

// One filing's holding lines into the person's record.
function foldLines(rec, parsed, meta) {
  if (parsed.noSecurities && !parsed.rows.length) {
    for (const k of Object.keys(rec.lines)) if ((rec.lines[k].filed || '') < meta.filed) rec.lines[k] = { ...rec.lines[k], shares: 0, filed: meta.filed, acc: meta.acc };
  }
  const latestByKey = new Map();
  parsed.rows.forEach((row, order) => {
    if (row.post == null || !row.title) return;
    if (shareClassOf(row.title) === 'preferred') return;
    const k = lineKey(row);
    const date = row.date || parsed.period || meta.filed;
    const prev = latestByKey.get(k);
    if (!prev || date > prev.date || (date === prev.date && order > prev.order)) latestByKey.set(k, { row, date, order });
  });
  // The numbered holdings of one name go by the newest full filing: lines of
  // an older one it no longer lists are gone, and an older filing read later
  // adds nothing back. An amendment may list only the line it corrects.
  const amendment = isAmendment(meta.form) || isAmendment(parsed.form);
  const familyOfLine = (l) => familyOf(l.cls, l.di, l.nature, l.note);
  const named = new Set([...latestByKey.values()].map(({ row }) => familyOf(shareClassOf(row.title), row.di, row.nature, row.natureNote)));
  const newerFull = new Set(Object.values(rec.lines).filter((l) => !l.amended && l.filed > meta.filed).map(familyOfLine));
  if (!amendment) {
    for (const [k, l] of Object.entries(rec.lines)) if (l.filed < meta.filed && !latestByKey.has(k) && named.has(familyOfLine(l))) delete rec.lines[k];
  }
  for (const [k, { row, date }] of latestByKey) {
    const cur = rec.lines[k];
    if (cur && (cur.filed > meta.filed || (cur.filed === meta.filed && cur.asOf > date))) continue;
    if (newerFull.has(familyOf(shareClassOf(row.title), row.di, row.nature, row.natureNote))) continue;
    rec.lines[k] = {
      title: row.title, cls: shareClassOf(row.title), di: row.di === 'I' ? 'I' : 'D',
      nature: row.di === 'I' ? (row.nature || null) : null, note: row.di === 'I' ? (row.natureNote || null) : null,
      shares: Math.round(row.post), asOf: date, filed: meta.filed, acc: meta.acc, ...(amendment ? { amended: true } : {}),
    };
  }
}

// Shares by class across every line, plus how much is direct vs indirect.
export function holdingTotals(rec) {
  const byClass = {};
  let direct = 0, indirect = 0, asOf = null;
  for (const line of Object.values(rec?.lines || {})) {
    if (!(line.shares > 0)) continue;
    byClass[line.cls] = (byClass[line.cls] || 0) + line.shares;
    if (line.di === 'I') indirect += line.shares; else direct += line.shares;
    if (!asOf || line.asOf > asOf) asOf = line.asOf;
  }
  return { byClass, direct, indirect, total: direct + indirect, asOf };
}
