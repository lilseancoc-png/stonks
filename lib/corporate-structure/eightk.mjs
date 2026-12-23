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
//
// v2 (2026-12-22): Huang was reinstated on 2026-11-22 and the reader had no
// word for it, so the page kept Kress as interim CEO; and the Dec 9 pay filing
// retells the November resignation, which would have read as a second one.
// Now a reinstatement counts as an appointment (and brings back a person an
// earlier 8-K removed), and a sentence that only retells an event from well
// before the filing is background. leadershipRead() gives one word for the
// whole filing (depart, appoint, change, reinstate, pay), which the news read
// uses so a pay filing is never read as a resignation.
import { nameTokens } from './forms.mjs';

export const EIGHTK_READ_VERSION = 2;
const MAX_SENTENCES = 14;
const MAX_CHARS = 4000;

const ROLE_RE = /chief executive officer|\bceo\b|chief financial officer|\bcfo\b|(?<!vice[ -])\bpresident\b|\bchair(?:man|woman|person)?\b|member of the board|\bdirector\b/i;
const DEPART_RE = /\b(?:resign(?:ed|s|ing|ation)?|retire(?:d|s|ment)?|retiring|step(?:ped|s|ping)? down|depart(?:ed|ure|s)?|terminat(?:ed|ion|es)|cease[sd]? to (?:serve|be)|will not stand for re-?election|not to stand for re-?election|left the company)\b/gi;
const APPOINT_RE = /\b(?:reinstat(?:ed?|es|ing|ement)|re-?appoint(?:ed|s|ment)?|appoint(?:ed|s|ment)?|named(?! executive officers?)|elect(?:ed|s|ion)?|promot(?:ed|ion)|will (?:become|succeed)|succeed(?:ed|s)?|to serve as)\b/gi;
// "will continue to serve as CFO", "remain CFO": keeps a role, changes none.
const KEEP_RE = /\b(?:continue[sd]? to serve|will continue|remain(?:s|ed)?)\b/i;
const REINSTATE_RE = /\breinstat(?:ed?|es|ing|ement)\b/i;
const PAY_RE = /\b(?:compensat(?:ion|ory)|base salar(?:y|ies)|salary|bonus(?:es)?|incentive plan|cash incentive|equity awards?|restricted stock|rsus?|psus?|stock options?|severance|retention (?:award|grant|rsu)s?|stipend|offer letter)\b/i;
// An 8-K is due four business days after the event, so an event dated more
// than this many days before the filing is being retold, not reported.
const BACKGROUND_DAYS = 12;
const HEADING_RE = /departure of directors or (?:certain|principal) officers[;,.]?\s*(?:election of directors[;,.]?\s*)?(?:appointment of (?:certain|principal) officers[;,.]?\s*)?(?:compensatory arrangements of (?:certain|principal) officers[;,.]?)?/ig;

// Item 5.02 of an 8-K, as plain text (htmlToText output), cut into the
// sentences that name a top role. Item 5.02 to the next item heading; the
// whole text when the heading is not found.
function item502(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const start = t.search(/item\s*5\.02/i);
  let body = start >= 0 ? t.slice(start) : t;
  const next = body.slice(10).search(/\bitem\s*(?:[1-8]\.\d{2}|9\.01)\b/i);
  if (next >= 0) body = body.slice(0, next + 10);
  return { found: start >= 0, body: body.replace(HEADING_RE, ' ') };
}
// Sentence ends: a period after a lower-case word or a closing bracket,
// not after an initial ("Colette M. Kress") or "Mr." / "Inc.".
const sentencesOf = (body) => body.split(/(?<=[a-z0-9)\]]{2}[.;])\s+(?=[A-Z"“(])/).map((x) => x.trim()).filter(Boolean);

// A sentence that only retells an earlier event: every full date in it is
// well before the filing, or it says "previously disclosed" with no date near
// the filing. `filed` = the filing's ISO date; without it nothing is dropped.
export function isBackground(sentence, filed) {
  const f = Date.parse(String(filed || '').slice(0, 10) + 'T12:00:00Z');
  if (!Number.isFinite(f)) return false;
  const near = f - BACKGROUND_DAYS * 86400000;
  const dates = [...String(sentence || '').matchAll(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s*((?:19|20)\d{2})\b/gi)]
    .map((m) => Date.UTC(Number(m[3]), MONTHS.indexOf(m[1].toLowerCase()), Number(m[2]), 12)).filter(Number.isFinite);
  if (dates.length) return Math.max(...dates) < near;
  return /\bpreviously (?:disclosed|announced|reported)\b/i.test(String(sentence || ''));
}

export function leadershipSentences(text, { filed = null } = {}) {
  const parts = sentencesOf(item502(text).body);
  const out = [];
  let chars = 0;
  for (const s of parts) {
    if (s.length < 20 || !ROLE_RE.test(s) || isBackground(s, filed)) continue;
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

// "Following his reinstatement", "in connection with her appointment": the
// event is named in passing; the sentence that reports it is elsewhere.
const PASSING_RE = /\b(?:[Ff]ollowing|[Aa]fter|[Uu]pon|[Ss]ince|[Gg]iven|[Ii]n connection with|[Ii]n light of|[Ii]n recognition of|[Aa]s a result of|[Pp]rior to|[Bb]efore)\s+(?:his|her|their|such|the|that|(?:[A-Z][\w.-]*\s+){0,3}[A-Z][\w.-]*['’]s?)\s+(?:\w+\s+)?(?:reinstatement|resignation|appointment|departure|retirement|election|promotion|termination)\b/g;
// "if her employment is terminated without cause": a contract term.
const TERM_RE = /\b(?:if|in the event|without cause|good reason|severance|change (?:in|of) control|at.will)\b/i;

// One word for a 5.02 filing, by rules: 'reinstate' (a leader came back),
// 'change' (someone left and someone was named), 'depart', 'appoint', 'pay'
// (pay only; nobody joins or leaves), or 'unclear'. `text` is the filing as
// plain text, `filed` its ISO date. `line`: the sentence that says it.
export function leadershipRead(text, { filed = null } = {}) {
  const { found, body } = item502(text);
  if (!found) return { kind: 'unclear', line: null };
  let depart = null, appoint = null, back = null;
  for (const s of sentencesOf(body)) {
    if (s.length < 20 || isBackground(s, filed)) continue;
    const t = s.replace(PASSING_RE, ' ');
    const roleish = ROLE_RE.test(t) || /\bofficer\b|\bboard\b/i.test(t);
    if (!roleish) continue;
    DEPART_RE.lastIndex = 0; APPOINT_RE.lastIndex = 0;
    if (REINSTATE_RE.test(t)) back ||= s;
    else {
      const d = [...t.matchAll(DEPART_RE)].some((m) => !/^terminat/i.test(m[0]) || !TERM_RE.test(t));
      if (d) depart ||= s;
      if (APPOINT_RE.test(t) && !(KEEP_RE.test(t) && !/\b(?:appoint|named|elect|promot)/i.test(t))) appoint ||= s;
    }
    DEPART_RE.lastIndex = 0; APPOINT_RE.lastIndex = 0;
  }
  const cut = (x) => (x ? x.slice(0, 260) : null);
  if (back) return { kind: 'reinstate', line: cut(back) };
  if (depart && appoint) return { kind: 'change', line: cut(depart) };
  if (depart) return { kind: 'depart', line: cut(depart) };
  if (appoint) return { kind: 'appoint', line: cut(appoint) };
  if (PAY_RE.test(body)) return { kind: 'pay', line: cut(sentencesOf(body).find((x) => PAY_RE.test(x)) || null) };
  return { kind: 'unclear', line: null };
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
    // Someone an earlier 8-K removed can come back through a later one, by a
    // sentence that says so ("reinstated Jen-Hsun Huang as President ...").
    const people = rows.filter((p) => (p.active || p.leftBy8K) && !p.entity && p.name);
    for (const sentence of ch.sentences) {
      if (isBackground(sentence, ch.date)) continue;
      const back = REINSTATE_RE.test(sentence);
      for (const r of readLeadershipSentence(sentence, people)) {
        const p = r.person;
        if (p.leftBy8K && !(r.action === 'appoint' && back)) continue;
        // "Following his reinstatement as CEO, his salary was cut": already in the seat.
        if (r.action === 'appoint' && back && !p.leftBy8K && (r.roles.includes('ceo') ? p.ceo : true)) continue;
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
          p.leftBy8K = true;
          p.replacedBy = p.replacedBy || { name: null, role: left[0] || 'officer', at: ch.date, source: '8-K' };
          if (!p.director && !p.officer) p.active = false;
          notes.push(`${p.name} left as ${left.join(', ') || 'an officer'} (8-K filed ${ch.date}).`);
          applied.push({ date: ch.date, url: ch.url || null, name: p.name, action: 'left', roles: left });
        } else {
          if (p.titleAt && String(p.titleAt) > String(ch.date) && r.roles.includes('ceo')) continue;
          const got = [];
          if (p.leftBy8K) {
            p.active = true; delete p.leftBy8K; delete p.replacedBy; delete p.leftAt;
            if (r.roles.includes('president') && !r.roles.includes('ceo')) { p.officer = true; p.title = 'President'; p.titleAt = ch.date; got.push('President'); }
          }
          if (r.roles.includes('ceo')) {
            const surname = nameTokens(p.name).pop() || '';
            const keepCfo = /chief financial|\bcfo\b/i.test(p.title || '') && ch.sentences.some((x) => x.toLowerCase().includes(surname) && KEEP_RE.test(x) && /chief financial|\bcfo\b/i.test(x));
            p.ceo = true; p.officer = true; p.wasCeo = false;
            p.title = `${r.interim ? 'Interim ' : back && r.roles.includes('president') ? 'President and ' : ''}Chief Executive Officer${keepCfo ? ' and Chief Financial Officer' : ''}`;
            p.titleAt = ch.date;
            got.push(r.interim ? 'interim CEO' : 'CEO');
            // One CEO: anyone else still marked CEO from an older source steps aside.
            for (const o of rows) {
              if (o === p || !o.ceo || (o.titleAt && String(o.titleAt) > String(ch.date))) continue;
              o.ceo = false;
              // The interim holder keeps the seat they had besides it.
              if (/^interim chief executive officer/i.test(o.title || '')) o.title = String(o.title).replace(/^interim chief executive officer(?:\s+and\s+)?/i, '').trim() || o.title;
            }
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
          notes.push(`${p.name} ${back ? 'reinstated as' : 'appointed'} ${got.join(', ')} (8-K filed ${ch.date}).`);
          applied.push({ date: ch.date, url: ch.url || null, name: p.name, action: back ? 'reinstated' : 'appointed', roles: got.map((g) => ROLE_WORD[g] || g) });
        }
      }
    }
  }
  // A person who left with no successor named yet: fill in who holds the
  // seat now when the same filings name one.
  for (const a of applied.filter((x) => x.action === 'left')) {
    const p = rows.find((x) => x.name === a.name);
    const succ = applied.find((x) => x.action !== 'left' && x.date >= a.date && x.roles.some((r) => /CEO/.test(r)) && a.roles.includes('CEO'));
    if (p?.replacedBy && !p.replacedBy.name && succ) p.replacedBy = { ...p.replacedBy, name: succ.name, role: 'CEO' };
  }
  return applied;
}
