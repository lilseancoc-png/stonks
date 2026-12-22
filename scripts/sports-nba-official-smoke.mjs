// Smoke test for the NBA official injury report (2026-12-22, nba-market-6,
// lib/sports/nba-official.mjs): PropLine's official_status, the league's PDF
// as backup (read with the built-in PDF text reader), the overlay on ESPN's
// list, the loader's fallbacks and the rule version. Offline: the PDFs are
// built here.
//   node scripts/sports-nba-official-smoke.mjs
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  nbaReportSlots, normalizePropLineInjuries, overlayOfficial, parseInjuryPdf, parseInjuryReportLines, pdfTextLines, readNbaReportPdf,
  teamOfFullName, officialName, etToUtcMs, NBA_REPORT_BASE, PROPLINE_INJURIES_URL,
} from '../lib/sports/nba-official.mjs';
import { loadPropSources, teamCode, withOfficialReport } from '../lib/sports/prop-sources.mjs';
import { reportFor, OUT } from '../lib/sports/props.mjs';
import { nbaSelectiveVersion, nbaMarketFloor, nbaUsesLineupFallback } from '../lib/sports/nba-selection.mjs';

let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };

// --- A tiny PDF writer --------------------------------------------------------
// objects: array of strings (dictionary bodies) or { dict, stream, deflate }.
function makePdf(objects) {
  const parts = ['%PDF-1.5\n%\xe2\xe3\xcf\xd3\n'];
  const offsets = [];
  let pos = Buffer.byteLength(parts[0], 'latin1');
  const bufs = [Buffer.from(parts[0], 'latin1')];
  objects.forEach((o, i) => {
    offsets.push(pos);
    let chunk;
    if (typeof o === 'string') chunk = Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1');
    else {
      const raw = Buffer.from(o.stream, 'latin1'), data = o.deflate ? deflateSync(raw) : raw;
      chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< ${o.dict} /Length ${data.length}${o.deflate ? ' /Filter /FlateDecode' : ''} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    }
    bufs.push(chunk); pos += chunk.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
  bufs.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(bufs);
}
const esc = (t) => t.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
// Rows of [x, text] at a y each: one text object per cell, as report tools write.
function contentOf(rows) {
  return rows.map(([y, cells]) => cells.map(([x, t]) => `BT /F1 8 Tf 1 0 0 1 ${x} ${y} Tm (${esc(t)}) Tj ET`).join('\n')).join('\n');
}
// The same page with a 2-byte font: hex strings in TJ arrays and a ToUnicode map.
function cidContentOf(rows, codeOf) {
  return rows.map(([y, cells]) => cells.map(([x, t]) => {
    const words = t.split(' ');
    const arr = words.map((w, i) => '<' + [...(i ? ' ' : '') + w].map(codeOf).join('') + '>').join(' -15 ');
    return `BT /F2 8 Tf ${x} ${y} Td [${arr}] TJ ET`;
  }).join('\n')).join('\n');
}
const REPORT_ROWS = [
  [580, [[40, 'Injury Report: 12/22/26 02:30 PM']]],
  [560, [[40, 'Game Date'], [100, 'Game Time'], [160, 'Matchup'], [220, 'Team'], [360, 'Player Name'], [480, 'Current Status'], [560, 'Reason']]],
  [545, [[40, '12/22/2026'], [100, '07:00 (ET)'], [160, 'MIA@CHA'], [220, 'Charlotte Hornets'], [360, 'Ball, LaMelo'], [480, 'Out'], [560, 'Injury/Illness - Right Ankle; Sprain']]],
  [533, [[360, 'Miller, Brandon'], [480, 'Questionable'], [560, 'Injury/Illness - Left Hip;']]],
  [526, [[560, 'Soreness']]],
  [514, [[220, 'Miami Heat'], [360, 'Jaquez Jr., Jaime'], [480, 'Probable'], [560, 'Injury/Illness - Left Ankle; Sprain']]],
  [502, [[360, 'Herro, Tyler'], [480, 'Available'], [560, 'Injury/Illness - Right Foot; Surgery']]],
  [490, [[100, '10:00 (ET)'], [160, 'LAL@LAC'], [220, 'LA Clippers'], [360, 'Leonard, Kawhi'], [480, 'Doubtful'], [560, 'Injury/Illness - Right Knee; Inflammation']]],
  [478, [[220, 'Los Angeles Lakers'], [360, 'NOT YET SUBMITTED']]],
  [20, [[500, 'Page 1 of 1']]],
];
const simplePdf = makePdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 792 612] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
  { dict: '', stream: contentOf(REPORT_ROWS), deflate: true },
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
]);
// 2-byte codes: each character's code is its position in a shuffled alphabet,
// so only the ToUnicode map can read it back.
const chars = [...new Set(REPORT_ROWS.flatMap(([, cells]) => cells.flatMap(([, t]) => [...t, ' '])))];
const shuffled = chars.slice().sort((a, b) => (a.charCodeAt(0) * 7919) % 97 - (b.charCodeAt(0) * 7919) % 97 || a.localeCompare(b));
const codeOf = (c) => (shuffled.indexOf(c) + 3).toString(16).padStart(4, '0');
const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n'
  + `${shuffled.length} beginbfchar\n` + shuffled.map((c) => `<${codeOf(c)}> <${c.charCodeAt(0).toString(16).padStart(4, '0')}>`).join('\n') + '\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop end end';
const cidPdf = makePdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 792 612] /Contents 4 0 R /Resources << /Font << /F2 5 0 R >> >> >>',
  { dict: '', stream: cidContentOf(REPORT_ROWS, codeOf), deflate: true },
  '<< /Type /Font /Subtype /Type0 /BaseFont /ArialMT /Encoding /Identity-H /ToUnicode 6 0 R >>',
  { dict: '', stream: cmap, deflate: true },
]);

const expectRows = (parsed) => {
  const by = Object.fromEntries(parsed.rows.map((r) => [r.name, r]));
  assert.deepEqual(parsed.rows.map((r) => r.name), ['LaMelo Ball', 'Brandon Miller', 'Jaime Jaquez Jr.', 'Tyler Herro', 'Kawhi Leonard']);
  assert.equal(by['LaMelo Ball'].team, 'cha'); assert.equal(by['LaMelo Ball'].status, 'Out');
  assert.equal(by['Brandon Miller'].reason, 'Injury/Illness - Left Hip; Soreness', 'a wrapped reason joins its row');
  assert.equal(by['Jaime Jaquez Jr.'].team, 'mia'); assert.equal(by['Jaime Jaquez Jr.'].status, 'Probable');
  assert.equal(by['Tyler Herro'].status, 'Available');
  assert.equal(by['Kawhi Leonard'].team, 'lac'); assert.equal(by['Kawhi Leonard'].matchup, 'LAL@LAC');
  assert.equal(by['LaMelo Ball'].game_utc, '2026-12-23T00:00:00.000Z', '7:00 PM ET in December is 00:00 UTC');
  assert.equal(by['Kawhi Leonard'].game_utc, '2026-12-23T03:00:00.000Z');
  assert.equal(parsed.report_utc, '2026-12-22T19:30:00.000Z', 'the header sets the report time');
  assert.deepEqual(parsed.not_submitted, ['lal']);
};

await check('PDF text reader: Type1 font, Flate stream, one text object per cell', () => {
  const lines = pdfTextLines(simplePdf);
  assert.ok(lines.some((l) => l.startsWith('12/22/2026 07:00 (ET) MIA@CHA Charlotte Hornets Ball, LaMelo Out')), lines.join('\n'));
  expectRows(parseInjuryPdf(simplePdf));
});
await check('PDF text reader: 2-byte font with a ToUnicode map, hex TJ arrays', () => {
  expectRows(parseInjuryPdf(cidPdf));
});
await check('Row parser: names, suffixes, accents, name particles, two teams on one line', () => {
  const r = parseInjuryReportLines(['12/23/2026 07:30 (ET) DAL@OKC Dallas Mavericks Dončić, Luka Out Injury/Illness - Left Calf; Strain Oklahoma City Thunder Gilgeous-Alexander, Shai Available G League - Two-Way']);
  assert.deepEqual(r.rows.map((x) => [x.name, x.team, x.status]), [['Luka Dončić', 'dal', 'Out'], ['Shai Gilgeous-Alexander', 'okc', 'Available']]);
  assert.equal(r.rows[0].reason, 'Injury/Illness - Left Calf; Strain', 'the next team name ends a reason');
  // A last name that starts with a lowercase particle (audit 1, 2026-12-22).
  const pa = parseInjuryReportLines(['12/23/2026 07:30 (ET) ORL@MIA Orlando Magic da Silva, Tristan Out Injury/Illness - Left Ankle; Sprain']);
  assert.deepEqual(pa.rows.map((x) => [x.name, x.status]), [['Tristan da Silva', 'Out']]);
  const pv = parseInjuryReportLines(['12/23/2026 07:30 (ET) ORL@MIA Miami Heat van Vleet, Fred Questionable Rest']);
  assert.deepEqual(pv.rows.map((x) => x.name), ['Fred van Vleet']);
  assert.equal(officialName('Porter Jr.', 'Michael'), 'Michael Porter Jr.');
  assert.equal(teamOfFullName('Los Angeles Clippers'), 'lac');
  assert.equal(teamOfFullName('Golden State Warriors'), 'gs');
  assert.equal(teamOfFullName('Nowhere Nine'), null);
});
await check('Report slots: 15 minutes back two hours, then hourly; ET names', () => {
  const s = nbaReportSlots(Date.parse('2026-12-22T19:40:00Z'));
  assert.deepEqual(s.slice(0, 3).map((x) => x.name), ['2026-12-22_02_30PM', '2026-12-22_02_15PM', '2026-12-22_02_00PM']);
  assert.equal(s[0].url, NBA_REPORT_BASE + '2026-12-22_02_30PM.pdf');
  assert.equal(s.length, 18);
  assert.ok(s.every((x, i) => i === 0 || Date.parse(x.report_utc) < Date.parse(s[i - 1].report_utc)), 'newest first');
  // Summer time: 5:00 PM EDT is 21:00 UTC.
  assert.equal(new Date(etToUtcMs('2026-07-01', 17, 0)).toISOString(), '2026-07-01T21:00:00.000Z');
  assert.equal(nbaReportSlots(Date.parse('2026-07-01T21:05:00Z'))[0].name, '2026-07-01_05_00PM');
});
await check('PDF backup: skips 403 slots, reads the newest posted report', async () => {
  const now = Date.parse('2026-12-22T19:40:00Z'), seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    return String(url).endsWith('_02_00PM.pdf') ? new Response(simplePdf, { status: 200 }) : new Response('no', { status: 403 });
  };
  const r = await readNbaReportPdf({ now, fetchImpl });
  assert.equal(r.state, 'ok'); assert.equal(r.probes, 3); assert.equal(r.slot, '2026-12-22_02_00PM'); assert.equal(r.rows.length, 5);
  const none = await readNbaReportPdf({ now, fetchImpl: async () => new Response('no', { status: 403 }) });
  assert.equal(none.state, 'unavailable'); assert.equal(none.probes, 18);
  const html = await readNbaReportPdf({ now, fetchImpl: async () => new Response('<html>', { status: 200 }) });
  assert.equal(html.state, 'unavailable', 'a page that is not a PDF is not read');
});

const propLineBody = { sport: 'basketball_nba', count: 4, players: [
  { player_name: 'LaMelo Ball', player_id: 'nba:1630163', espn_athlete_id: '4432816', team: 'Charlotte Hornets', team_abbr: 'CHA', status: 'Out', status_source: 'espn', official_status: 'Out', official_reason: 'Injury/Illness - Right Ankle; Sprain', official_report_at: '2026-12-22T19:30:00Z', official_game_at: '2026-12-23T00:00:00Z' },
  { player_name: 'Tyler Herro', player_id: 'nba:1629639', espn_athlete_id: '4395725', team: 'Miami Heat', team_abbr: 'MIA', status: 'Out', status_source: 'espn', official_status: 'Available', official_reason: '', official_report_at: '2026-12-22T19:30:00Z', official_game_at: '2026-12-23T00:00:00Z' },
  { player_name: 'Kel\'el Ware', player_id: 'nba:1642276', espn_athlete_id: null, team: 'Miami Heat', team_abbr: 'MIA', status: 'Out', status_source: 'nba_official', official_status: 'Out', official_reason: 'G League - On Assignment', official_report_at: '2026-12-22T19:30:00Z', official_game_at: '2026-12-23T00:00:00Z' },
  { player_name: 'Day Toda', player_id: 'nba:1', espn_athlete_id: '99', team: 'Boston Celtics', team_abbr: 'BOS', status: 'Day-To-Day', status_source: 'espn', official_status: null },
] };
await check('PropLine feed: official rows only, ids and teams kept', () => {
  const n = normalizePropLineInjuries(propLineBody, teamCode);
  assert.equal(n.rows.length, 3, 'a player with no official status is ESPN-only');
  assert.deepEqual(n.rows.map((r) => [r.name, r.team, r.status, r.espn_id]), [['LaMelo Ball', 'cha', 'Out', '4432816'], ['Tyler Herro', 'mia', 'Available', '4395725'], ["Kel'el Ware", 'mia', 'Out', '']]);
  assert.equal(n.report_utc, '2026-12-22T19:30:00.000Z');
  assert.throws(() => normalizePropLineInjuries([], teamCode));
});

const now = Date.parse('2026-12-22T19:45:00Z');
const espnReports = [
  { name: 'LaMelo Ball', espn_id: '4432816', team: 'cha', team_name: 'Charlotte Hornets', status: 'Out', report_utc: '2026-12-22T18:00:00Z', detail: 'Ankle' },
  { name: 'Tyler Herro', espn_id: '4395725', team: 'mia', team_name: 'Miami Heat', status: 'Out', report_utc: '2026-12-22T15:00:00Z', detail: 'Foot surgery' },
  { name: 'Jayson Tatum', espn_id: '4065648', team: 'bos', team_name: 'Boston Celtics', status: 'Out', report_utc: '2026-12-20T15:00:00Z', detail: 'Achilles' },
];
await check('Overlay: official status wins, ESPN kept beside it, official-only players added', () => {
  const official = { state: 'ok', ...normalizePropLineInjuries(propLineBody, teamCode) };
  const { reports, counts } = overlayOfficial(espnReports, official, now);
  const by = Object.fromEntries(reports.map((r) => [r.name, r]));
  assert.equal(by['Tyler Herro'].status, 'Available'); assert.equal(by['Tyler Herro'].espn_status, 'Out'); assert.equal(by['Tyler Herro'].status_source, 'nba_official');
  assert.equal(by['LaMelo Ball'].status, 'Out');
  assert.equal(by["Kel'el Ware"].status, 'Out'); assert.equal(by["Kel'el Ware"].official_only, true);
  assert.equal(by['Jayson Tatum'].status, 'Out', 'a player the official report leaves out keeps ESPN');
  assert.equal(by['Jayson Tatum'].status_source, undefined);
  assert.deepEqual(counts, { players: 3, matched: 2, changed: 1, added: 1, stale: 0 });
  // What the props board reads: Herro plays, Ware is skipped.
  assert.equal(OUT.test(reportFor({ name: 'Tyler Herro', provider_ids: { espn: '4395725' } }, reports, 'mia', 'nba').status), false);
  assert.equal(OUT.test(reportFor({ name: "Kel'el Ware", provider_ids: {} }, reports, 'mia', 'nba').status), true);
  // Nothing read: nothing changes.
  assert.equal(overlayOfficial(espnReports, { state: 'unavailable', rows: [] }, now).reports, espnReports);
});
await check('Overlay: the next game first, finished games and old reports left out', () => {
  const rows = [
    { name: 'Tyler Herro', team: 'mia', status: 'Questionable', game_utc: '2026-12-24T00:00:00Z', report_utc: '2026-12-22T19:30:00Z' },
    { name: 'Tyler Herro', team: 'mia', status: 'Out', game_utc: '2026-12-23T00:00:00Z', report_utc: '2026-12-22T19:30:00Z' },
    { name: 'LaMelo Ball', team: 'cha', status: 'Available', game_utc: '2026-12-22T10:00:00Z', report_utc: '2026-12-22T19:30:00Z' },
    { name: 'Jayson Tatum', team: 'bos', status: 'Available', game_utc: '2026-12-23T00:00:00Z', report_utc: '2026-12-21T12:00:00Z' },
  ];
  const { reports, counts } = overlayOfficial(espnReports, { state: 'ok', rows }, now);
  const by = Object.fromEntries(reports.map((r) => [r.name, r]));
  assert.equal(by['Tyler Herro'].status, 'Out', "tonight's designation, not tomorrow's");
  assert.equal(by['LaMelo Ball'].status, 'Out', 'a game that ended this morning says nothing about tonight');
  assert.equal(by['Jayson Tatum'].status, 'Out', 'a report over a day old is not used');
  assert.equal(counts.stale, 2);
});
await check('Overlay: a game under way yields to his next one', () => {
  // now = 2026-12-22 19:45Z; the game that tipped at 18:00Z is under way.
  const rows = [
    { name: 'Tyler Herro', team: 'mia', status: 'Out', game_utc: '2026-12-22T18:00:00Z', report_utc: '2026-12-22T17:30:00Z' },
    { name: 'Tyler Herro', team: 'mia', status: 'Probable', game_utc: '2026-12-23T23:00:00Z', report_utc: '2026-12-22T19:30:00Z' },
    { name: 'Jayson Tatum', team: 'bos', status: 'Out', game_utc: '2026-12-22T18:00:00Z', report_utc: '2026-12-22T17:30:00Z' },
  ];
  const by = Object.fromEntries(overlayOfficial(espnReports, { state: 'ok', rows }, now).reports.map((r) => [r.name, r]));
  assert.equal(by['Tyler Herro'].status, 'Probable', 'the next game, not the one being played');
  assert.equal(by['Jayson Tatum'].status, 'Out', 'with no later game listed the one under way still counts');
});

// The loader: PropLine first, the PDF when PropLine fails or has no official
// status, ESPN alone when both fail; nothing when the switch is off.
const espnBody = { status: 'success', timestamp: new Date(now - 60000).toISOString(), injuries: [
  { displayName: 'Miami Heat', injuries: [{ status: 'Out', date: '2026-12-22T15:00Z', shortComment: 'Foot surgery', athlete: { displayName: 'Tyler Herro', id: '4395725', team: { abbreviation: 'MIA' }, position: { abbreviation: 'G' } } }] },
] };
const loader = (proplineInjuries, pdf) => {
  const calls = { propline: 0, pdf: 0 };
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('espn.com')) return new Response(JSON.stringify(espnBody), { status: 200 });
    if (u.startsWith(PROPLINE_INJURIES_URL)) { calls.propline++; return proplineInjuries(); }
    if (u.startsWith(NBA_REPORT_BASE)) { calls.pdf++; return pdf(u); }
    return new Response('[]', { status: 200 });
  };
  return { calls, run: (env = { PROPLINE_API_KEY: 'test-key' }) => loadPropSources({ sport: 'nba', now, env, fetchImpl, parts: ['injuries'] }) };
};
await check('Loader: PropLine official status laid over ESPN', async () => {
  const l = loader(() => new Response(JSON.stringify(propLineBody), { status: 200, headers: { 'x-daily-used': '41', 'x-daily-limit': '1000' } }), () => new Response('no', { status: 403 }));
  const s = await l.run();
  assert.equal(s.injuries.state, 'ok');
  assert.equal(s.injuries.official.state, 'ok'); assert.equal(s.injuries.official.source, 'propline');
  assert.equal(s.injuries.reports.find((r) => r.name === 'Tyler Herro').status, 'Available');
  assert.equal(s.injuries.provider, 'ESPN injuries + NBA official report');
  assert.equal(l.calls.propline, 1); assert.equal(l.calls.pdf, 0, 'no PDF read when PropLine has the report');
  assert.equal(s.propline_quota.used, 41, 'the request counts toward the day');
});
await check('Loader: PropLine refused, the league PDF stands in', async () => {
  const l = loader(() => new Response('{}', { status: 403 }), (u) => (u.endsWith('_02_30PM.pdf') ? new Response(simplePdf, { status: 200 }) : new Response('no', { status: 403 })));
  const s = await l.run();
  assert.equal(s.injuries.official.state, 'ok'); assert.equal(s.injuries.official.source, 'nba_pdf');
  assert.equal(s.injuries.official.propline_state, 'refused'); assert.equal(s.injuries.official.propline_http_status, 403);
  assert.equal(s.injuries.reports.find((r) => r.name === 'Tyler Herro').status, 'Available', 'the PDF lists Herro Available');
  assert.ok(s.injuries.reports.some((r) => r.name === 'LaMelo Ball' && r.status === 'Out' && r.official_only));
  assert.equal(l.calls.pdf, 2, '2:45 PM not posted yet, 2:30 PM read');
});
await check('Loader: a refused key is not asked again for six hours in one process', async () => {
  // Only the real fetch is cached, so stand a stub in for the global fetch.
  const realFetch = globalThis.fetch;
  let propline = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('espn')) return new Response(JSON.stringify(espnBody), { status: 200 });
    if (u.startsWith(PROPLINE_INJURIES_URL)) { propline++; return new Response('{}', { status: 403 }); }
    return new Response('no', { status: 403 });
  };
  try {
    const read = (at) => loadPropSources({ sport: 'nba', now: at, env: { PROPLINE_API_KEY: 'refused-key' }, parts: ['injuries'] });
    const a = await read(now), b = await read(now + 10 * 60000), c = await read(now + 7 * 3600000);
    assert.equal(a.injuries.official.propline_state, 'refused');
    assert.equal(b.injuries.official.propline_state, 'refused', 'still refused ten minutes later');
    assert.equal(propline, 2, 'asked at the start and again after six hours, not in between');
    assert.equal(c.injuries.official.propline_http_status, 403);
  } finally { globalThis.fetch = realFetch; }
});
await check('Loader: PropLine with no official status also falls back to the PDF', async () => {
  const l = loader(() => new Response(JSON.stringify({ sport: 'basketball_nba', count: 1, players: [propLineBody.players[3]] }), { status: 200 }), () => new Response('no', { status: 403 }));
  const s = await l.run();
  assert.equal(s.injuries.official.state, 'unavailable'); assert.equal(s.injuries.official.propline_state, 'no_official');
  assert.equal(s.injuries.official.probes, 18);
  assert.equal(s.injuries.reports.find((r) => r.name === 'Tyler Herro').status, 'Out', 'both failed: ESPN as before');
  assert.equal(s.injuries.provider, 'ESPN injuries');
});
await check('Loader: no key reads the PDF; the switch off reads neither', async () => {
  const l = loader(() => new Response('{}', { status: 500 }), () => new Response(simplePdf, { status: 200 }));
  const s = await l.run({});
  assert.equal(l.calls.propline, 0); assert.equal(s.injuries.official.source, 'nba_pdf'); assert.equal(s.injuries.official.propline_state, 'not_configured');
  const off = loader(() => new Response(JSON.stringify(propLineBody), { status: 200 }), () => new Response(simplePdf, { status: 200 }));
  const t = await off.run({ PROPLINE_API_KEY: 'k', SPORTS_NBA_OFFICIAL_INJURIES: '0' });
  assert.equal(t.injuries.official, undefined); assert.equal(off.calls.propline + off.calls.pdf, 0);
  // NFL never reads it.
  const nfl = await loadPropSources({ sport: 'nfl', now, env: { PROPLINE_API_KEY: 'k' }, parts: ['injuries'], fetchImpl: async (u) => (String(u).includes('espn') ? new Response(JSON.stringify(espnBody), { status: 200 }) : assert.fail('nfl read ' + u)) });
  assert.equal(nfl.injuries.official, undefined);
});
await check('ESPN down: the official report does not stand in for it', () => {
  const r = withOfficialReport({ state: 'unavailable', reports: [] }, { state: 'ok', source: 'propline', rows: [{ name: 'A B', team: 'mia', status: 'Out' }] }, now);
  assert.equal(r.state, 'unavailable'); assert.deepEqual(r.reports, []); assert.equal(r.official.state, 'ok');
});
await check('Rule versions: nba-market-6 by default, each switch steps back', () => {
  assert.equal(nbaSelectiveVersion({}), 'nba-market-6');
  assert.equal(nbaSelectiveVersion({ SPORTS_NBA_OFFICIAL_INJURIES: '0' }), 'nba-market-5');
  assert.equal(nbaSelectiveVersion({ SPORTS_NBA_LINEUP_FALLBACK: '0' }), 'nba-market-4');
  assert.equal(nbaSelectiveVersion({ SPORTS_NBA_LOOSE_FLOOR: '0' }), 'nba-market-3');
  assert.equal(nbaMarketFloor('nba-market-6'), 0.45);
  assert.equal(nbaUsesLineupFallback('nba-market-6'), true);
});

console.log(`sports-nba-official-smoke: ${passed} checks passed`);
