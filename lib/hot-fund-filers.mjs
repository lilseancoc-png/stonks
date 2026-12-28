// Which 13F filers do not count as funds in the hot-fund screen (2027-01-06,
// docs/forced-liquidation.md "Who counts as a fund").
//
// The screen looks for a trading book that grew fast and may be borrowed: when
// the gains reverse, its lender can make it sell. Every large holder files the
// same 13F form, though, so the screen also caught companies reporting stakes
// in their own suppliers and customers, state money, insurers and managers who
// run mutual funds. Those are not borrowed trading books, so they are left out
// of the flagged list, with the reason shown on the page. (A company that has
// pledged a stake for a loan belongs in the pledge tracker, not here.)
//
// The table is kept by hand, by SEC filer number. A filer that is not listed
// counts as a fund until someone checks it. When a new name shows up on the
// Forced Liquidation page, look up what it is and add a row here if it is not a
// fund that borrows; when unsure, leave it out of the table. Hedge funds do not
// belong here. The table lists filers whether or not the screen flags them.
export const HOT_FUND_FILERS_CHECKED = '2026-12-28';

export const HOT_FUND_FILER_KINDS = Object.freeze({
  'company': { label: 'Company', why: 'A company reporting its own stakes in other companies' },
  'bank-insurer': { label: 'Bank or insurer', why: 'A bank or insurer investing its own money' },
  'public-money': { label: 'State or pension money', why: 'A government, central bank or pension investor' },
  'foundation': { label: 'Foundation', why: 'A foundation, endowment or charity' },
  'private-equity': { label: 'Private equity', why: 'Holds stakes in companies it bought or backed' },
  'fund-company': { label: 'Fund company', why: 'Runs mutual funds and client accounts, not one borrowed book' },
});

export const HOT_FUND_FILERS = {
  'company': {
    1652044: 'Alphabet', 1018724: 'Amazon', 1053906: 'Artal Group', 1067983: 'Berkshire Hathaway', 1589122: 'Exor',
    1331875: 'Fidelity National Financial', 1521365: 'Glencore', 2017993: 'Hancock Prospecting', 889232: 'Investor AB', 60086: 'Loews',
    1096343: 'Markel Group', 1045810: 'NVIDIA', 1162777: 'Partners Value Investments', 1065521: 'SoftBank Group', 1543151: 'Uber',
    1397960: 'Woodbridge',
  },
  'bank-insurer': {
    2029723: 'American Family Investments', 1964189: 'Auto-Owners Insurance Co', 20286: 'Cincinnati Financial', 1279885: 'Cincinnati Insurance Co',
    1697728: 'Daiichi Life Insurance Co', 887818: 'Factory Mutual Insurance Co', 1783464: 'Japan Post Holdings', 59558: 'Lincoln National',
    67088: 'Mitsubishi UFJ Financial Group', 1142206: 'Mitsui Sumitomo Insurance Co', 852743: 'MUFG Bank', 1730464: 'Nan Shan Life Insurance Co',
    905591: 'Nippon Life Insurance Co', 1496637: 'Norinchukin Bank', 315032: 'State Farm', 937760: 'Sumitomo Life Insurance Co',
    1022837: 'Sumitomo Mitsui Financial Group', 1021249: 'USAA',
  },
  'public-money': {
    1484429: 'Alecta', 1553562: 'AMF Tjanstepension', 1535452: 'Andra AP-fonden', 1434819: 'APG Asset Management NV',
    1323255: 'APG Asset Management US', 2105395: 'ATP (Arbejdsmarkedets Tillaegspension)', 1694164: 'AustralianSuper', 2012816: 'Aware Super',
    1965704: 'Bank of Korea', 1876496: 'Border to Coast Pensions Partnership', 1731118: 'Bpifrance', 1056947: 'Caisse des Depots',
    1908923: 'Czech National Bank', 1600177: 'Employees Provident Fund Board', 1540880: 'Fjarde AP-fonden', 1269094: 'Folketrygdfondet',
    1603328: 'Forsta AP-fonden', 1661580: 'Ilmarinen Mutual Pension Insurance Co', 1948391: 'Japan Science & Technology Agency',
    1537783: 'Kentucky Retirement Systems', 1698810: 'Local Pensions Partnership Investment', 1704268: 'Mubadala Investment Co',
    1588873: 'Municipal Employees Retirement System of Michigan', 2126778: 'Narodna banka Slovenska', 1608046: 'National Pension Service',
    937567: 'Ontario Teachers Pension Plan', 1897090: 'PensionDanmark', 1730073: 'PFA Pension', 1472190: 'PGGM Investments',
    1767640: 'Public Investment Fund (Saudi Arabia)', 1658020: 'Railway Pension Investments', 315054: 'Regents of the University of California',
    1918181: 'Saudi Central Bank', 1021944: 'Temasek Holdings (Private)', 1730896: 'United Super (Cbus)',
    1698484: 'Varma Mutual Pension Insurance Co',
  },
  'foundation': {
    1103139: 'Adventist Health System', 1535839: 'Donor Advised Charitable Giving', 1166559: 'Gates Foundation Trust',
    1082621: 'Harvard Management Co', 908551: 'Hershey Trust Co', 316011: 'Lilly Endowment', 2006397: 'Mastercard Foundation',
    1785342: 'National Philanthropic Trust', 1197921: 'W. K. Kellogg Foundation Trust', 1026720: 'Wellcome Trust',
  },
  'private-equity': {
    1034196: 'Advent International', 1449434: 'Apollo Management Holdings', 1040508: 'Bain Capital Investors', 1711889: 'BC Partners Advisors',
    2069049: 'BC Partners PE', 1527166: 'Carlyle Group', 1560123: 'Catterton Management', 1576350: 'GTCR', 1399770: 'Kohlberg Kravis Roberts',
    1175523: 'Leonard Green & Partners', 1803274: 'Platinum Equity Advisors', 1731509: 'SB Investment Advisers (SoftBank Vision Fund)',
    1418226: 'Silver Lake Group', 1450701: 'Thoma Bravo', 1903793: 'TPG GP A',
  },
  'fund-company': {
    1112520: 'Akre Capital Management', 936753: 'Ariel Investments', 1697748: 'ARK Investment Management', 1535385: 'Artemis Investment Management',
    1466153: 'Artisan Partners', 1088875: 'Baillie Gifford & Co', 1017918: 'BAMCO (Baron Capital)',
    1015079: 'Brandes Investment Partners', 895213: 'Capital International Inc', 1562230: 'Capital International Investors',
    1065350: 'Capital International Ltd', 1065349: 'Capital International Sarl', 1422848: 'Capital Research Global Investors',
    1165797: 'Causeway Capital Management', 1284812: 'Cohen & Steers', 1574947: 'Comgest', 1036325: 'Davis Selected Advisers',
    1050442: 'Disciplined Growth Investors', 200217: 'Dodge & Cox', 860561: 'Edgewood Management', 1305841: 'Epoch Investment Partners',
    1351950: 'Findlay Park Partners', 1325447: 'First Eagle Investment Management', 351173: 'Frontier Capital Management Co', 1569205: 'Fundsmith',
    1868537: 'Fundsmith Investment Services', 1375534: 'Generation Investment Management', 1697233: 'GQG Partners',
    1409661: 'Guinness Asset Management', 928196: 'Harding Loevner', 813917: 'Harris Associates', 1164833: 'Hotchkis & Wiley Capital Management',
    53417: 'Jennison Associates', 1106129: 'Jensen Investment Management', 1215838: 'Jupiter Asset Management', 1536592: 'Krane Funds Advisors',
    1544204: 'Liontrust Investment Partners', 1426092: 'Longview Partners (Guernsey)', 728100: 'Lord, Abbett & Co', 1070134: 'Mairs & Power',
    1055966: 'Marsico Capital Management', 903949: 'Nicholas Company', 948669: 'Parnassus Investments', 1837309: 'Polar Capital',
    1034524: 'Polen Capital Management', 763212: 'PRIMECAP Management', 1418427: 'Robeco Schweiz', 1508097: 'Sanders Capital',
    1020066: 'Sands Capital Management', 1427008: 'Smead Capital Management', 1290668: 'Sustainable Growth Advisers',
    1591505: 'Swan Global Investments', 850401: 'TCW Group', 1601407: 'Troy Asset Management', 1541448: 'Veritas Asset Management',
    814133: 'Wasatch Advisors', 1061186: 'WCM Investment Management', 1177719: 'Westfield Capital Management Co',
    1644956: 'William Blair Investment Management', 900973: 'Winslow Capital Management', 905567: 'Yacktman Asset Management',
    1276918: 'Zevenbergen Capital Investments',
  },
};

const BY_CIK = new Map();
for (const [kind, rows] of Object.entries(HOT_FUND_FILERS)) for (const [cik, name] of Object.entries(rows)) BY_CIK.set(cik, { kind, name });

const cikKey = (cik) => String(cik ?? '').trim().replace(/^0+/, '');

// null for a fund (or a filer nobody has checked), else why it is left out.
// coveredCompany: the filer's name is one of the companies the site covers, so
// it is that company whether or not the table lists it.
export function hotFundFilerKind(cik, coveredCompany = false) {
  const kind = BY_CIK.get(cikKey(cik))?.kind || (coveredCompany ? 'company' : null);
  return kind ? { kind, label: HOT_FUND_FILER_KINDS[kind].label, why: HOT_FUND_FILER_KINDS[kind].why } : null;
}
