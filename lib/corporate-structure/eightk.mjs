// Leadership changes from 8-K item 5.02 filings, read by rules (no AI).
//
// The Leadership view takes roles from the proxy and from Forms 3/4/5. A CEO
// who resigns between proxies kept showing as CEO until the next proxy
// (NVIDIA: Jen-Hsun Huang resigned on 2026-11-11, Colette Kress became
// interim CEO and Harvey C. Jones chair, and the page still read Huang a
// month later). The collector now keeps the leadership sentences of every
// 5.02 8-K filed after the proxy (leadershipSentences), and the view applies
// them to the people it already knows (applyEightKChanges): only named,
// known people, only the top seats (CEO, president, chair, CFO, director),
// and only when the sentence says plainly who left or who was appointed.
// Anything it cannot place stays a note; nothing is guessed.
import { nameTokens } from './forms.mjs';

export const EIGHTK_READ_VERSION = 1;
const MAX_SENTENCES = 14;
const MAX_CHARS = 4000;

const ROLE_RE = /chief executive officer|\bceo\b|chief financial officer|\bcfo\b|(?<!vice[ -])\bpresident\b|\bchair(?:man|woman|person)?\b|member of the board|\bdirector\b/i;
const DEPART_RE = /\b(?:resign(?:ed|s|ing|ation)?|retire(?:d|s|ment)?|retiring|step(?:ped|s|ping)? down|depart(?:ed|ure|s)?|terminat(?:ed|ion|es)|cease[sd]? to (?:serve|be)|will not stand for re-?election|not to stand for re-?election|left the company)\b/gi;
const APPOINT_RE = /\b(?:appoint(?:ed|s|ment)?|named(?! executive officers?)|elect(?:ed|s|ion)?|promot(?:ed|ion)|will (?:become|succeed)|succeed(?:ed|s)?|to serve as)\b/gi;
// "will continue to serve as CFO", "remain CFO": keeps a role, changes none.
const KEEP_RE = /\b(?:continue[sd]? to serve|will continue|remain(?:s|ed)?)\b/i;

// Item 5.02 of an 8-K, as plain text (htmlToText output), cut into the
// sentences that name a top role. Item 5.02 to the next item heading; the
// whole text when the heading is not found.
export function leadershipSentences(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const start = t.search(/item\s*5\.02/i);
  let body = start >= 0 ? t.slice(start) : t;
  const next = body.slice(10).search(/\bitem\s*(?:[1-8]\.\d{2}|9\.01)\b/i);
  if (next >= 0) body = body.slice(0, next + 10);
  // Sentence ends: a period after a lower-case word or a closing bracket,
  // not after an initial ("Colette M. Kress") or "Mr." / "Inc.".
  const parts = body.split(/(?<=[a-z0-9)\]]{2}[.;])\s+(?=[A-Z"“(])/);
  const out = [];
  let chars = 0;
  for (const raw of parts) {
    const s = raw.trim();
    if (s.length < 20 || !ROLE_RE.test(s)) continue;
    if (!DEPART_RE.test(s) && !APPOINT_RE.test(s)) { DEPART_RE.lastIndex = 0; APPOINT_RE.lastIndex = 0; continue; }
    DEPART_RE.lastIndex = 0; APPOINT_RE.lastIndex = 0;
    const clip = s.slice(0, 600);
    if (chars + clip.length > MAX_CHARS) break;
    out.push(clip);
    chars += clip.length;
    if (out.length >= MAX_SENTENCES) break;
  }
  return out;
}

function rolesIn(text) {
  const s = String(text || '');
  const roles = new Set();
  if (/chief executive officer|\bceo\b/i.test(s)) roles.add('ceo');
  if (/chief financial officer|\bcfo\b/i.test(s)) roles.add('cfo');
  if (/(?<!vice[ -])\bpresident\b/i.test(s)) roles.add('president');
  if (/\bchair(?:man|woman|person)?\b(?! of the (?:audit|compensation|nominating|governance|\w+ committee))/i.test(s) && !/vice[ -]chair|committee chair|chair of the \w+ committee/i.test(s)) roles.add('chair');
  if (/member of the board|\bdirector\b|board of directors/i.test(s)) roles.add('director');
  return roles;
}

// Where a person is named in a sentence: their full name (first name or
// initial, then surname within a few words), or "Mr./Ms./Dr. Surname" when
// only one known person has that surname.
function mentionsOf(sentence, person, uniqueSurname) {
  const toks = nameTokens(person.name);
  if (toks.length < 2) return [];
  const last = toks[toks.length - 1];
  const first = toks[0];
  const lower = sentence.toLowerCase().replace(/[‐-―]/g, '-');
  const hits = [];
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Hyphens and spaces inside names vary ("Jen-Hsun" / "Jen Hsun").
  const lastRe = esc(last);
  const firstRe = esc(first).split('').join('[- ]?');
  const full = new RegExp(`\\b(?:${firstRe}|${esc(first[0])}\\.)[\\w.\\- ]{0,24}?\\b${lastRe}\\b`, 'g');
  let m;
  while ((m = full.exec(lower))) hits.push({ at: m.index, end: m.index + m[0].length });
  if (uniqueSurname) {
    const short = new RegExp(`\\b(?:mr|ms|mrs|dr)\\.?\\s+${lastRe}\\b`, 'g');
    while ((m = short.exec(lower))) hits.push({ at: m.index, end: m.index + m[0].length });
  }
  return hits.sort((a, b) => a.at - b.at);
}

function nearest(re, text, at, end) {
  re.lastIndex = 0;
  let best = null, m;
  while ((m = re.exec(text))) {
    const pos = m.index;
    const d = pos >= end ? pos - end : pos + m[0].length <= at ? at - (pos + m[0].length) : 0;
    if (!best || d < best.d) best = { d, pos, len: m[0].length };
  }
  re.lastIndex = 0;
  return best;
}

// The roles a sentence gives a person: the words after "as" / "to serve as"
// / "appointed" that follow the mention (or the action word), up to the next
// known person, a semicolon or 160 characters.
function roleTextAfter(sentence, from, stopAt) {
  const rest = sentence.slice(from, stopAt);
  const m = rest.match(/\b(?:as|to serve as|to the (?:role|position|office) of|appointed|named|elected|promoted to)\b/i);
  if (!m) return '';
  return rest.slice(m.index + m[0].length, m.index + m[0].length + 160).split(/;/)[0];
}

// Read one sentence into actions on known people: [{ person, action, roles,
// interim }]. `people` = the company's current rows (name + flags).
export function readLeadershipSentence(sentence, people) {
  const surnames = new Map();
  for (const p of people) {
    const t = nameTokens(p.name);
    const last = t[t.length - 1];
    if (last) surnames.set(last, (surnames.get(last) || 0) + 1);
  }
  const mentions = [];
  for (const p of people) {
    const t = nameTokens(p.name);
    const unique = surnames.get(t[t.length - 1]) === 1;
    for (const h of mentionsOf(sentence, p, unique)) mentions.push({ p, ...h });
  }
  if (!mentions.length) return [];
  mentions.sort((a, b) => a.at - b.at);
  const lower = sentence.toLowerCase();
  const out = [];
  const seen = new Set();
  for (let i = 0; i < mentions.length; i++) {
    const mt = mentions[i];
    if (seen.has(mt.p)) continue;
    const nextOther = mentions.slice(i + 1).find((x) => x.p !== mt.p);
    const prevOther = [...mentions.slice(0, i)].reverse().find((x) => x.p !== mt.p);
    const lo = prevOther ? prevOther.end : 0;
    const hi = nextOther ? nextOther.at : lower.length;
    const dep = nearest(DEPART_RE, lower.slice(lo, hi), mt.at - lo, mt.end - lo);
    const app = nearest(APPOINT_RE, lower.slice(lo, hi), mt.at - lo, mt.end - lo);
    let action = null;
    if (dep && (!app || dep.d < app.d)) action = 'depart';
    else if (app && (!dep || app.d < dep.d)) action = 'appoint';
    if (!action) continue;
    const hit = action === 'depart' ? dep : app;
    if (hit.d > 140) continue;
    const word = lower.slice(lo + hit.pos, lo + hit.pos + hit.len);
    // "X will succeed Y as CEO": Y is the one succeeded, not appointed.
    if (action === 'appoint' && /succeed/.test(word) && lo + hit.pos < mt.at) continue;
    // Read the role words after whichever comes later: the mention or the
    // action word ("the resignation of X as CEO", "X was appointed Chair").
    const from = Math.max(mt.end, lo + hit.pos);
    let roleText = roleTextAfter(sentence, from, hi);
    if (!roleText && action === 'appoint' && /succeed/.test(word) && nextOther) roleText = roleTextAfter(sentence, nextOther.end, Math.min(lower.length, nextOther.end + 200));
    if (!roleText && action === 'appoint' && lo + hit.pos >= mt.end) roleText = sentence.slice(lo + hit.pos + hit.len, Math.min(hi, lo + hit.pos + hit.len + 160));
    const roles = rolesIn(roleText);
    if (!roles.size) continue;
    if (action === 'appoint' && KEEP_RE.test(sentence.slice(Math.max(0, lo + hit.pos - 40), lo + hit.pos + hit.len + 10)) && !/appoint|named|elect/i.test(sentence.slice(lo + hit.pos, lo + hit.pos + hit.len))) continue;
    seen.add(mt.p);
    out.push({ person: mt.p, action, roles: [...roles], interim: action === 'appoint' && /\b(?:interim|acting)\b/i.test(roleText), effective: effectiveDate(sentence) });
  }
  return out;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
// "effective January 1, 2027" / "effective as of March 3, 2027": the date a
// change takes hold, when the sentence names one (ISO), else null.
export function effectiveDate(sentence) {
  const m = String(sentence || '').match(/\beffective(?:\s+as\s+of)?\s+([A-Z][a-z]+)\s+(\d{1,2}),\s*(20\d{2})/i);
  const mi = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (mi < 0) return null;
  return `${m[3]}-${String(mi + 1).padStart(2, '0')}-${String(Number(m[2])).padStart(2, '0')}`;
}

const ROLE_WORD = { ceo: 'CEO', cfo: 'CFO', president: 'President', chair: 'Chair', director: 'director' };

// Apply the read 8-Ks (oldest first) to the people rows. `changes`: the
// collector's c.eightK values ({ date, url, sentences }). Returns the changes
// applied, for the view's `eightK` block; `notes` gets one line per change.
export function applyEightKChanges(rows, changes, notes = [], { todayIso = null } = {}) {
  const list = (Array.isArray(changes) ? changes : []).filter((c) => c && c.date && Array.isArray(c.sentences) && c.sentences.length)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const applied = [];
  for (const ch of list) {
    const people = rows.filter((p) => p.active && !p.entity && p.name);
    for (const sentence of ch.sentences) {
      for (const r of readLeadershipSentence(sentence, people)) {
        const p = r.person;
        // A change that takes hold later is noted, not applied yet.
        if (r.effective && todayIso && r.effective > todayIso) {
          notes.push(`${p.name} ${r.action === 'depart' ? 'leaves as' : 'becomes'} ${r.roles.map((x) => ROLE_WORD[x] || x).join(', ')} from ${r.effective} (8-K filed ${ch.date}).`);
          continue;
        }
        if (r.action === 'depart') {
          // A newer insider filing that still names the role wins.
          if (p.titleAt && String(p.titleAt) > String(ch.date)) continue;
          const left = [];
          if (r.roles.includes('ceo') && p.ceo) { p.ceo = false; left.push('CEO'); }
          if (r.roles.includes('chair') && p.chair) { p.chair = false; p.boardRoles = (p.boardRoles || []).filter((x) => !/\bchair/i.test(x) || /vice/i.test(x)); left.push('Chair'); }
          if (r.roles.includes('director') && p.director) { p.director = false; left.push('director'); }
          if (r.roles.includes('cfo') && p.officer && /chief financial|\bcfo\b/i.test(p.title || '')) left.push('CFO');
          if (r.roles.includes('president') && p.officer && /(?<!vice[ -])\bpresident\b/i.test(p.title || '')) left.push('President');
          const officerGone = r.roles.some((x) => x === 'ceo' || x === 'cfo' || x === 'president') && p.officer;
          if (officerGone) {
            const keep = String(p.title || '').split(/,|\band\b/).map((x) => x.trim()).filter((x) => x && !r.roles.some((k) => rolesIn(x).has(k)));
            p.title = keep.length ? keep.join(', ') : null;
            if (!p.title) p.officer = false;
          }
          if (!left.length && !officerGone) continue;
          p.leftAt = ch.date;
          p.replacedBy = p.replacedBy || { name: null, role: left[0] || 'officer', at: ch.date, source: '8-K' };
          if (!p.director && !p.officer) p.active = false;
          notes.push(`${p.name} left as ${left.join(', ') || 'an officer'} (8-K filed ${ch.date}).`);
          applied.push({ date: ch.date, url: ch.url || null, name: p.name, action: 'left', roles: left });
        } else {
          if (p.titleAt && String(p.titleAt) > String(ch.date) && r.roles.includes('ceo')) continue;
          const got = [];
          if (r.roles.includes('ceo')) {
            const surname = nameTokens(p.name).pop() || '';
            const keepCfo = /chief financial|\bcfo\b/i.test(p.title || '') && ch.sentences.some((x) => x.toLowerCase().includes(surname) && KEEP_RE.test(x) && /chief financial|\bcfo\b/i.test(x));
            p.ceo = true; p.officer = true; p.wasCeo = false;
            p.title = `${r.interim ? 'Interim ' : ''}Chief Executive Officer${keepCfo ? ' and Chief Financial Officer' : ''}`;
            p.titleAt = ch.date;
            got.push(r.interim ? 'interim CEO' : 'CEO');
            // One CEO: anyone else still marked CEO from an older source steps aside.
            for (const o of rows) if (o !== p && o.ceo && !(o.titleAt && String(o.titleAt) > String(ch.date))) o.ceo = false;
          }
          if (r.roles.includes('chair')) {
            p.chair = true; p.director = true; p.chairAt = ch.date;
            p.boardRoles = [...new Set([...(p.boardRoles || []).filter((x) => !/\bchair/i.test(x)), 'Chair of the Board'])];
            got.push('Chair');
            // One chair: an older chair seat goes to the newly named one.
            for (const o of rows) {
              if (o === p || !o.chair || (o.chairAt && String(o.chairAt) > String(ch.date))) continue;
              o.chair = false; o.boardRoles = (o.boardRoles || []).filter((x) => !/\bchair/i.test(x) || /vice/i.test(x));
            }
          } else if (r.roles.includes('director') && !p.director) { p.director = true; got.push('director'); }
          if (r.roles.includes('cfo') && !r.roles.includes('ceo') && !/chief financial|\bcfo\b/i.test(p.title || '')) {
            p.officer = true; p.title = `${r.interim ? 'Interim ' : ''}Chief Financial Officer`; p.titleAt = ch.date; got.push('CFO');
          }
          if (!got.length) continue;
          p.appointedAt = ch.date;
          notes.push(`${p.name} appointed ${got.join(', ')} (8-K filed ${ch.date}).`);
          applied.push({ date: ch.date, url: ch.url || null, name: p.name, action: 'appointed', roles: got.map((g) => ROLE_WORD[g] || g) });
        }
      }
    }
  }
  // A person who left with no successor named yet: fill in who holds the
  // seat now when the same filings name one.
  for (const a of applied.filter((x) => x.action === 'left')) {
    const p = rows.find((x) => x.name === a.name);
    const succ = applied.find((x) => x.action === 'appointed' && x.date >= a.date && x.roles.some((r) => /CEO/.test(r)) && a.roles.includes('CEO'));
    if (p?.replacedBy && !p.replacedBy.name && succ) p.replacedBy = { ...p.replacedBy, name: succ.name, role: 'CEO' };
  }
  return applied;
}
