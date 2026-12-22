// The NBA's official injury report (2026-12-22, Owner: "Read PropLine
// official_status (the NBA official injury report), with the NBA injury PDFs
// as backup").
//
// Teams must file the report with the league (by 5 PM local the day before a
// game, again on game day), and since 2025-12-22 the league posts it as a PDF
// every 15 minutes at
//   https://ak-static.cms.nba.com/referee/injury/Injury-Report_<YYYY-MM-DD>_<HH>_<MM><AM|PM>.pdf
// (US Eastern time; a slot with no report answers 403). Each row is one
// player: game date, time, matchup, team, "Last, First", status (Out,
// Doubtful, Questionable, Probable, Available) and the reason.
//
// Two ways in, one row shape:
// - PropLine's injury feed (`/v1/sports/basketball_nba/injuries`) carries
//   the official designation beside ESPN's wording on every NBA player
//   (`official_status`, `official_reason`, `official_report_at`,
//   `official_game_at`). One request a read (PropLine's free plan: 1,000 a
//   day for all sports).
// - When that read fails or holds no official designation, the PDF itself
//   (free, no key, no PropLine request), read with a small built-in PDF text
//   reader (no dependency).
// ESPN's report stays the base list; overlayOfficial() replaces the status
// of every player the official report lists for an upcoming game and adds
// the ones only the official report lists. A player the official report
// leaves out keeps ESPN's status (an unlisted player is usually available,
// but a team that has not filed yet lists nobody). No AI.
import { inflateSync, inflateRawSync, constants as zlibConstants } from 'node:zlib';
import { foldName } from './read.mjs';
import { nbaOfficialInjuriesOn } from './nba-selection.mjs';

export const NBA_OFFICIAL_VERSION = 'nba-official-1';
export const OFFICIAL_STATUSES = Object.freeze(['Out', 'Doubtful', 'Questionable', 'Probable', 'Available']);
export const NBA_REPORT_BASE = 'https://ak-static.cms.nba.com/referee/injury/Injury-Report_';
export const PROPLINE_INJURIES_URL = 'https://api.prop-line.com/v1/sports/basketball_nba/injuries';
// A designation counts for a game that has not started yet or started under
// four hours ago (the report keeps games already under way); a report older
// than a day says nothing about tonight.
export const OFFICIAL_GAME_GRACE_MS = 4 * 3600 * 1000;
export const OFFICIAL_REPORT_MAX_AGE_MS = 24 * 3600 * 1000;
// PDF backup: 15-minute slots back two hours, then each hour back to twelve
// (overnight the league posts less often); at most this many probes and
// this long in all.
export const PDF_PROBES = 18;
export const PDF_BUDGET_MS = 9000;
export const PDF_MAX_BYTES = 5 * 1024 * 1024;
const PDF_HEADERS = Object.freeze({ 'User-Agent': 'Mozilla/5.0 (compatible; data job)', Referer: 'https://official.nba.com/', Accept: 'application/pdf' });

// Owner Settings site switch "NBA official injury report" (on by default).
export const nbaOfficialOn = nbaOfficialInjuriesOn;

// The 30 teams as the report names them (full names), to our team codes.
export const NBA_FULL_NAMES = Object.freeze({
  atl: 'Atlanta Hawks', bkn: 'Brooklyn Nets', bos: 'Boston Celtics', cha: 'Charlotte Hornets', chi: 'Chicago Bulls', cle: 'Cleveland Cavaliers',
  dal: 'Dallas Mavericks', den: 'Denver Nuggets', det: 'Detroit Pistons', gs: 'Golden State Warriors', hou: 'Houston Rockets', ind: 'Indiana Pacers',
  lac: 'LA Clippers', lal: 'Los Angeles Lakers', mem: 'Memphis Grizzlies', mia: 'Miami Heat', mil: 'Milwaukee Bucks', min: 'Minnesota Timberwolves',
  no: 'New Orleans Pelicans', ny: 'New York Knicks', okc: 'Oklahoma City Thunder', orl: 'Orlando Magic', phi: 'Philadelphia 76ers', phx: 'Phoenix Suns',
  por: 'Portland Trail Blazers', sa: 'San Antonio Spurs', sac: 'Sacramento Kings', tor: 'Toronto Raptors', utah: 'Utah Jazz', wsh: 'Washington Wizards',
});
const TEAM_PATTERNS = Object.entries({ ...NBA_FULL_NAMES, lac: 'L(?:os )?A(?:ngeles)? Clippers' })
  .map(([code, name]) => [code, name]).sort((a, b) => b[1].length - a[1].length);
const TEAM_RE = new RegExp('\\b(' + TEAM_PATTERNS.map(([, n]) => n.replace(/ /g, '\\s+')).join('|') + ')\\b', 'g');
export function teamOfFullName(name) {
  const key = String(name || '').replace(/\s+/g, ' ').trim();
  for (const [code, pattern] of TEAM_PATTERNS) if (new RegExp('^' + pattern.replace(/ /g, '\\s+') + '$', 'i').test(key)) return code;
  return null;
}

const statusOf = (s) => OFFICIAL_STATUSES.find((x) => x.toLowerCase() === String(s || '').trim().toLowerCase()) || null;
const isoOrNull = (s) => (Number.isFinite(Date.parse(s)) ? new Date(Date.parse(s)).toISOString() : null);

// PropLine's injury feed -> official rows. Rows with no official designation
// are left out (they are ESPN's list, which the base read has already).
export function normalizePropLineInjuries(body, teamCode) {
  if (!Array.isArray(body?.players)) throw new Error('unexpected injury response');
  const rows = [];
  for (const p of body.players) {
    const status = statusOf(p?.official_status);
    if (!status || !p.player_name) continue;
    rows.push({
      name: String(p.player_name), provider_id: p.player_id ? String(p.player_id) : null, espn_id: p.espn_athlete_id ? String(p.espn_athlete_id) : '',
      team: teamCode(p.team_abbr || '', 'nba') || teamOfFullName(p.team) || '', status, reason: String(p.official_reason || '').slice(0, 300),
      report_utc: isoOrNull(p.official_report_at), game_utc: isoOrNull(p.official_game_at), espn_status: p.status_source === 'nba_official' ? null : String(p.status || '') || null,
    });
  }
  const times = rows.map((r) => Date.parse(r.report_utc)).filter(Number.isFinite);
  return { rows, report_utc: times.length ? new Date(Math.max(...times)).toISOString() : null };
}

// --- US Eastern time helpers (DST-aware, no clock read) ---------------------
function etParts(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}
// An ET wall-clock time to UTC: guess with the -05:00 offset, then correct by
// what that guess reads in ET.
export function etToUtcMs(date, hour, minute) {
  const guess = Date.parse(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-05:00`);
  if (!Number.isFinite(guess)) return NaN;
  const back = etParts(guess), [y, m, d] = date.split('-').map(Number);
  const want = Date.UTC(y, m - 1, d, hour, minute), got = Date.parse(`${back.date}T${String(back.hour).padStart(2, '0')}:${String(back.minute).padStart(2, '0')}:00Z`);
  return guess + (want - got);
}

// The report slots to try, newest first: the 15-minute slots of the last two
// hours, then the top of each hour back to twelve hours.
export function nbaReportSlots(now, max = PDF_PROBES) {
  const out = [], seen = new Set();
  const add = (ms) => {
    const { date, hour, minute } = etParts(ms);
    const h12 = hour % 12 === 0 ? 12 : hour % 12, ampm = hour < 12 ? 'AM' : 'PM';
    const name = `${date}_${String(h12).padStart(2, '0')}_${String(minute).padStart(2, '0')}${ampm}`;
    if (seen.has(name)) return;
    seen.add(name);
    out.push({ name, url: NBA_REPORT_BASE + name + '.pdf', report_utc: new Date(etToUtcMs(date, hour, minute)).toISOString() });
  };
  const q = 15 * 60000, start = Math.floor(now / q) * q;
  for (let t = start; t > now - 2 * 3600000 && out.length < max; t -= q) add(t);
  const h = 3600000;
  for (let t = Math.floor((now - 2 * 3600000) / h) * h; t > now - 12 * h && out.length < max; t -= h) add(t);
  return out.slice(0, max);
}

// --- A small PDF text reader -------------------------------------------------
// Enough for the league's generated reports: Flate streams, object streams,
// ToUnicode maps, and the text operators (Tj, TJ, ', ", Tm, Td, TD, T*, Tf).
// Text pieces are grouped into lines by their y position and ordered by x.
function inflateAny(bytes) {
  try { return inflateSync(bytes); } catch { /* try a looser read */ }
  try { return inflateSync(bytes, { finishFlush: zlibConstants.Z_SYNC_FLUSH }); } catch { /* raw deflate? */ }
  try { return inflateRawSync(bytes, { finishFlush: zlibConstants.Z_SYNC_FLUSH }); } catch { return null; }
}
function pdfObjects(buf) {
  const s = buf.toString('latin1'), objects = new Map(), streams = [];
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(s))) {
    const num = Number(m[1]), bodyStart = re.lastIndex;
    const end = s.indexOf('endobj', bodyStart);
    if (end < 0) break;
    const body = s.slice(bodyStart, end);
    const st = body.search(/\bstream\r?\n/);
    if (st >= 0) {
      const dict = body.slice(0, st);
      const dataStart = bodyStart + st + body.slice(st).match(/^stream\r?\n/)[0].length;
      const lenM = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
      let dataEnd = lenM ? dataStart + Number(lenM[1]) : s.indexOf('endstream', dataStart);
      if (dataEnd < dataStart || dataEnd > s.length) dataEnd = s.indexOf('endstream', dataStart);
      let data = buf.subarray(dataStart, dataEnd);
      if (/\/FlateDecode/.test(dict)) data = inflateAny(data);
      else if (/\/Filter/.test(dict)) data = null;
      streams.push({ num, dict, data });
      objects.set(num, { dict, stream: data });
    } else objects.set(num, { dict: body, stream: null });
    re.lastIndex = end + 6;
  }
  // Objects packed in object streams (PDF 1.5+).
  for (const st of streams) {
    if (!/\/Type\s*\/ObjStm/.test(st.dict) || !st.data) continue;
    const n = Number(st.dict.match(/\/N\s+(\d+)/)?.[1]), first = Number(st.dict.match(/\/First\s+(\d+)/)?.[1]);
    if (!Number.isFinite(n) || !Number.isFinite(first)) continue;
    const text = st.data.toString('latin1'), head = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = head[2 * i], off = head[2 * i + 1], next = i + 1 < n ? head[2 * i + 3] : text.length - first;
      if (!Number.isFinite(num) || objects.has(num)) continue;
      objects.set(num, { dict: text.slice(first + off, first + next), stream: null });
    }
  }
  return { objects, streams };
}
const hexBytes = (h) => { const c = h.replace(/[^0-9a-f]/gi, ''); const out = []; for (let i = 0; i < c.length; i += 2) out.push(parseInt((c.slice(i, i + 2) + '0').slice(0, 2), 16)); return out; };
const utf16 = (bytes) => { let s = ''; for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]); return s; };
function parseCMap(text) {
  const map = new Map();
  let width = 1;
  const cs = text.match(/begincodespacerange\s*<([0-9a-f]+)>/i);
  if (cs) width = Math.max(1, Math.ceil(cs[1].length / 2));
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]*)>/gi)) map.set(parseInt(m[1], 16), utf16(hexBytes(m[2])));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(<[0-9a-f]*>|\[[^\]]*\])/gi)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      if (!(hi >= lo) || hi - lo > 65535) continue;
      if (m[3][0] === '[') {
        const list = [...m[3].matchAll(/<([0-9a-f]*)>/gi)].map((x) => utf16(hexBytes(x[1])));
        for (let c = lo; c <= hi && c - lo < list.length; c++) map.set(c, list[c - lo]);
      } else {
        const base = hexBytes(m[3].slice(1, -1));
        for (let c = lo; c <= hi; c++) {
          const b = base.slice(); b[b.length - 1] += c - lo;
          map.set(c, utf16(b));
        }
      }
    }
  }
  return { width, map };
}
// Resource font name -> its ToUnicode map, from every font dictionary.
function fontMaps(objects) {
  const byObj = new Map(), byName = new Map();
  for (const [num, o] of objects) {
    if (!/\/Type\s*\/Font\b/.test(o.dict)) continue;
    const ref = o.dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
    const cm = ref && objects.get(Number(ref[1]))?.stream;
    if (cm) byObj.set(num, parseCMap(cm.toString('latin1')));
  }
  for (const [, o] of objects) {
    for (const fm of o.dict.matchAll(/\/Font\s*<<([^>]*)>>/g)) {
      for (const r of fm[1].matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) if (byObj.has(Number(r[2]))) byName.set(r[1], byObj.get(Number(r[2])));
    }
  }
  return byName;
}
function decodeBytes(bytes, cmap) {
  if (!cmap) return bytes.map((b) => String.fromCharCode(b)).join('');
  let s = '';
  for (let i = 0; i + cmap.width <= bytes.length; i += cmap.width) {
    let code = 0;
    for (let k = 0; k < cmap.width; k++) code = (code << 8) | bytes[i + k];
    s += cmap.map.has(code) ? cmap.map.get(code) : (cmap.width === 1 ? String.fromCharCode(code) : '');
  }
  return s;
}
function literalBytes(src, i) {
  // src[i] === '('; returns [bytes, nextIndex]
  const out = []; let depth = 1; i++;
  while (i < src.length && depth > 0) {
    const c = src[i];
    if (c === '\\') {
      const n = src[i + 1];
      const esc = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
      if (n in esc) { out.push(esc[n]); i += 2; continue; }
      if (/[0-7]/.test(n)) { const oct = src.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0]; out.push(parseInt(oct, 8) & 255); i += 1 + oct.length; continue; }
      if (n === '\r' || n === '\n') { i += 2; if (n === '\r' && src[i] === '\n') i++; continue; }
      i += 1; continue;
    }
    if (c === '(') depth++;
    if (c === ')') { depth--; if (depth === 0) { i++; break; } }
    out.push(c.charCodeAt(0) & 255); i++;
  }
  return [out, i];
}
function contentPieces(src, fonts) {
  const pieces = [];
  const stack = [];
  let font = null, x = 0, y = 0, lx = 0, ly = 0, leading = 0;
  const emit = (text) => { if (text) pieces.push({ x, y, text }); };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '%') { while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++; continue; }
    if (c === '(') { const [b, n] = literalBytes(src, i); stack.push({ str: b }); i = n; continue; }
    if (c === '<' && src[i + 1] !== '<') { const e = src.indexOf('>', i); stack.push({ str: hexBytes(src.slice(i + 1, e)) }); i = e + 1; continue; }
    if (c === '[') {
      const items = []; i++;
      while (i < src.length && src[i] !== ']') {
        const d = src[i];
        if (/\s/.test(d)) { i++; continue; }
        if (d === '(') { const [b, n] = literalBytes(src, i); items.push({ str: b }); i = n; continue; }
        if (d === '<') { const e = src.indexOf('>', i); items.push({ str: hexBytes(src.slice(i + 1, e)) }); i = e + 1; continue; }
        const m = src.slice(i).match(/^[-+]?\d*\.?\d+/);
        if (m) { items.push({ num: Number(m[0]) }); i += m[0].length; continue; }
        i++;
      }
      stack.push({ arr: items }); i++; continue;
    }
    if (c === '/') { const m = src.slice(i).match(/^\/[^\s/<>[\]()%]+/); stack.push({ name: m[0].slice(1) }); i += m[0].length; continue; }
    const num = src.slice(i).match(/^[-+]?\d*\.?\d+/);
    if (num && /[-+.\d]/.test(c)) { stack.push({ num: Number(num[0]) }); i += num[0].length; continue; }
    const op = src.slice(i).match(/^[A-Za-z'"*]+/);
    if (!op) { i++; continue; }
    i += op[0].length;
    const o = op[0], args = stack.splice(0), nums = args.filter((a) => a.num != null).map((a) => a.num);
    const str = (a) => decodeBytes(a.str || [], font);
    if (o === 'BT') { x = lx = 0; y = ly = 0; }
    else if (o === 'Tf') { const n = args.find((a) => a.name); font = n ? fonts.get(n.name) || null : null; }
    else if (o === 'Tm' && nums.length >= 6) { x = lx = nums[4]; y = ly = nums[5]; }
    else if ((o === 'Td' || o === 'TD') && nums.length >= 2) { if (o === 'TD') leading = -nums[1]; lx += nums[0]; ly += nums[1]; x = lx; y = ly; }
    else if (o === 'TL' && nums.length) leading = nums[0];
    else if (o === 'T*') { ly -= leading; x = lx; y = ly; }
    else if (o === 'Tj') { const s = args.find((a) => a.str); if (s) emit(str(s)); }
    else if (o === "'" || o === '"') { ly -= leading; x = lx; y = ly; const s = args.find((a) => a.str); if (s) emit(str(s)); }
    else if (o === 'TJ') {
      const arr = args.find((a) => a.arr);
      if (arr) emit(arr.arr.map((a) => (a.str ? str(a) : a.num < -200 ? ' ' : '')).join(''));
    }
  }
  return pieces;
}
// The report's text as lines, top to bottom, page by page.
export function pdfTextLines(buf) {
  const { objects, streams } = pdfObjects(buf);
  const fonts = fontMaps(objects);
  const lines = [];
  for (const st of streams) {
    if (!st.data || /\/(?:Type\s*\/(?:ObjStm|XRef)|Subtype\s*\/(?:Image|Type1C|CIDFontType0C|OpenType)|Length1)\b/.test(st.dict)) continue;
    const src = st.data.toString('latin1');
    if (!/\bBT\b/.test(src) || /begincmap/.test(src)) continue;
    const pieces = contentPieces(src, fonts).filter((p) => p.text.trim());
    const rows = [];
    for (const p of pieces.sort((a, b) => b.y - a.y || a.x - b.x)) {
      const row = rows.find((r) => Math.abs(r.y - p.y) <= 2);
      if (row) row.items.push(p); else rows.push({ y: p.y, items: [p] });
    }
    for (const r of rows.sort((a, b) => b.y - a.y)) lines.push(r.items.sort((a, b) => a.x - b.x).map((p) => p.text.trim()).join(' ').replace(/\s+/g, ' ').trim());
  }
  return lines.filter(Boolean);
}

// --- The report's rows -------------------------------------------------------
// "Last, First Status" inside one segment of a row (team names, dates,
// times and matchups are cut out first, so a team name never runs into a
// player's last name).
const WORD = "\\p{Lu}[\\p{L}\\p{M}.'\u2019\\-]*";
// A last name may start with lowercase particles ("da Silva, Tristan",
// "van Vleet"), whole words only, so a reason's last word never joins it.
const PARTICLES = '(?:(?<![\\p{L}])(?:da|de|del|della|der|di|do|dos|du|la|le|van|von|ten|ter) )*';
const PLAYER_STATUS = new RegExp('(' + PARTICLES + WORD + "(?: [\\p{L}\\p{M}.'\u2019\\-]+){0,3}), (" + WORD + '(?: ' + WORD + '){0,2}) (' + OFFICIAL_STATUSES.join('|') + ')(?![\\p{L}])', 'gu');
// "Jackson Jr., Jaren" -> "Jaren Jackson Jr."
export function officialName(last, first) {
  const m = String(last).match(/^(.*?)\s+(Jr\.?|Sr\.?|II|III|IV|V)$/);
  return m ? `${first} ${m[1]} ${m[2]}` : `${first} ${last}`;
}
const MARKERS = new RegExp([
  '(\\d{2})\\/(\\d{2})\\/(\\d{4})',                       // game date
  '(\\d{1,2}):(\\d{2})\\s*\\(ET\\)',                      // game time
  '\\b([A-Z]{2,4})@([A-Z]{2,4})\\b',                      // matchup
  '\\b(' + TEAM_PATTERNS.map(([, n]) => n.replace(/ /g, '\\s+')).join('|') + ')\\b',
  '(NOT YET SUBMITTED)',
].join('|'), 'gi');
export function parseInjuryReportLines(lines, { slot = null } = {}) {
  const rows = [], notSubmitted = new Set();
  let date = null, time = null, matchup = null, team = null, reportUtc = slot?.report_utc || null, last = null;
  const gameUtc = () => {
    if (!date || !time) return null;
    // Afternoon and evening games: the report's 12-hour clock has no AM / PM.
    const ms = etToUtcMs(date, time.h === 12 ? 12 : time.h + 12, time.m);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  };
  const readSegment = (text) => {
    const hits = [...text.matchAll(PLAYER_STATUS)];
    if (!hits.length) return false;
    hits.forEach((h, k) => {
      const end = k + 1 < hits.length ? hits[k + 1].index : text.length;
      last = { name: officialName(h[1].trim(), h[2].trim()), team: team || '', status: h[3], reason: text.slice(h.index + h[0].length, end).trim().slice(0, 300),
        game_date: date, matchup, game_utc: gameUtc(), report_utc: reportUtc };
      rows.push(last);
    });
    return true;
  };
  for (const raw of lines) {
    const line = String(raw).replace(/\s+/g, ' ').trim();
    const head = line.match(/Injury Report:\s*(\d{2})\/(\d{2})\/(\d{2,4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (head) {
      const y = head[3].length === 2 ? '20' + head[3] : head[3], h = (Number(head[4]) % 12) + (/pm/i.test(head[6]) ? 12 : 0);
      const ms = etToUtcMs(`${y}-${head[1]}-${head[2]}`, h, Number(head[5]));
      if (Number.isFinite(ms)) reportUtc = new Date(ms).toISOString();
      continue;
    }
    if (/^Page \d+ of \d+$/i.test(line) || /Game Date.*Game Time.*Matchup/i.test(line)) continue;
    let pos = 0, found = false, marked = false;
    for (const m of line.matchAll(MARKERS)) {
      if (readSegment(line.slice(pos, m.index))) found = true;
      marked = true;
      if (m[1]) date = `${m[3]}-${m[1]}-${m[2]}`;
      else if (m[4]) time = { h: Number(m[4]), m: Number(m[5]) };
      else if (m[6]) { matchup = `${m[6].toUpperCase()}@${m[7].toUpperCase()}`; team = null; }
      else if (m[8]) team = teamOfFullName(m[8]);
      else if (m[9]) { if (team) notSubmitted.add(team); last = null; }
      pos = m.index + m[0].length;
    }
    if (readSegment(line.slice(pos))) found = true;
    // A reason that wrapped onto its own line belongs to the row above.
    if (!found && !marked && last && line.length < 120) last.reason = (last.reason + ' ' + line).trim().slice(0, 300);
  }
  return { rows, report_utc: reportUtc, not_submitted: [...notSubmitted].sort() };
}
export function parseInjuryPdf(buf, opts = {}) {
  return parseInjuryReportLines(pdfTextLines(buf), opts);
}

// The newest posted report PDF, newest slot first, within the probe budget.
export async function readNbaReportPdf({ now, fetchImpl = fetch, max = PDF_PROBES, budgetMs = PDF_BUDGET_MS, clock = Date.now }) {
  const started = clock();
  let probes = 0;
  for (const slot of nbaReportSlots(now, max)) {
    if (clock() - started > budgetMs) break;
    probes++;
    let res;
    try { res = await fetchImpl(slot.url, { headers: PDF_HEADERS, signal: AbortSignal.timeout(Math.max(500, Math.min(4000, budgetMs - (clock() - started)))), redirect: 'follow' }); } catch { continue; }
    if (!res?.ok) continue;
    const size = Number(res.headers?.get?.('content-length'));
    if (size > PDF_MAX_BYTES) return { state: 'unavailable', probes, slot: slot.name, message: 'report too large' };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > PDF_MAX_BYTES || buf.subarray(0, 5).toString('latin1') !== '%PDF-') return { state: 'unavailable', probes, slot: slot.name, message: 'not a PDF' };
    const parsed = parseInjuryPdf(buf, { slot });
    if (!parsed.rows.length) return { state: 'unparsed', probes, slot: slot.name, bytes: buf.length, rows: [], not_submitted: parsed.not_submitted };
    return { state: 'ok', probes, slot: slot.name, report_utc: parsed.report_utc || slot.report_utc, rows: parsed.rows, not_submitted: parsed.not_submitted };
  }
  return { state: 'unavailable', probes, rows: [] };
}

// --- ESPN's list with the official designations laid over it ---------------
const nameKey = (n) => foldName(n).replace(/\s+(jr|sr|ii|iii|iv)$/, '');
export function overlayOfficial(reports, official, now) {
  const counts = { players: 0, matched: 0, changed: 0, added: 0, stale: 0 };
  if (official?.state !== 'ok' || !Array.isArray(official.rows)) return { reports, counts };
  const out = reports.map((r) => ({ ...r }));
  // One designation a player: his next game's (a 5 PM report lists tonight's
  // games and tomorrow's, and a player can be Out tonight, Questionable
  // tomorrow). A game already under way counts only when he has no later
  // one listed; rows with no game time come last.
  const seen = new Set();
  const order = (r) => { const ms = Date.parse(r.game_utc); return Number.isFinite(ms) ? (ms > now ? ms : ms + 1e15) : Infinity; };
  const rows = official.rows.slice().sort((a, b) => order(a) - order(b));
  for (const row of rows) {
    const reportMs = Date.parse(row.report_utc || official.report_utc), gameMs = Date.parse(row.game_utc);
    if (Number.isFinite(reportMs) && now - reportMs > OFFICIAL_REPORT_MAX_AGE_MS || Number.isFinite(gameMs) && gameMs < now - OFFICIAL_GAME_GRACE_MS) { counts.stale++; continue; }
    const who = row.espn_id || nameKey(row.name) + '|' + (row.team || '');
    if (seen.has(who)) continue;
    seen.add(who);
    counts.players++;
    const exact = row.espn_id ? out.filter((r) => r.espn_id && r.espn_id === row.espn_id) : [];
    const match = exact.length ? exact : out.filter((r) => nameKey(r.name) === nameKey(row.name) && (!row.team || !r.team || r.team === row.team));
    const fields = { status: row.status, status_source: 'nba_official', official_report_utc: row.report_utc || official.report_utc || null, official_game_utc: row.game_utc || null, official_reason: row.reason || '' };
    if (match.length) {
      counts.matched++;
      for (const r of match) {
        if (String(r.status).toLowerCase() !== row.status.toLowerCase()) counts.changed++;
        Object.assign(r, { espn_status: r.status }, fields);
      }
    } else {
      counts.added++;
      out.push({ name: row.name, espn_id: row.espn_id || '', team: row.team || '', team_name: NBA_FULL_NAMES[row.team] || '', position: '', report_utc: fields.official_report_utc, detail: row.reason || '', official_only: true, ...fields });
    }
  }
  return { reports: out, counts };
}
