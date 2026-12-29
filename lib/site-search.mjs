// Search by word (2026-12-28): one matcher for the Ctrl+K box, the sidebar's
// page filter and Mission Control's "Find a page". The old match looked for the
// typed text as one piece, so "insider buying" or "rate cut odds" found nothing.
// This one matches each word on its own against a page's name, its everyday
// names (`alias` in site-map.mjs), its group and its one-line description.
//
// Self-contained: app-js.mjs puts the function in the page with toString().
// It only orders what the caller hands it. Who may see an Owner page is decided
// before that (buildCorpus and the sidebar's own checks), never here.
//
// Off switch: SITE_SEARCH_WORDS=0 (Owner Settings) goes back to the old match.
export function searchByWord(env = process.env) {
  return !/^(0|off|false|no)$/i.test(String(env.SITE_SEARCH_WORDS ?? '').trim());
}

export function siteSearchFactory() {
  // Words that say nothing about which page is meant.
  var FILLER = {};
  'a about an and are at be by can do does find for from get give go has have how i if in is it its me of on open or page pages see should show tell that the there these this to was what when where which who why will with'.split(' ').forEach(function (w) { FILLER[w] = 1; });

  // Lower case, no accents or punctuation. "S&P", "P/E" and "M&A" stay one word.
  // Letters of every script stay: the sidebar is searched in the reader's language.
  function fold(text) {
    return String(text == null ? '' : text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').replace(/['\u2018\u2019]/g, '')
      .replace(/(^|[^a-z0-9])([a-z]) ?[&\/] ?([a-z])(?![a-z])/g, '$1$2&$3 ').replace(/[^\p{L}\p{N}&]+/gu, ' ').replace(/ &(?= )|^&|&$/g, ' ').replace(/ +/g, ' ').trim();
  }
  function split(text) { var f = fold(text); return f ? f.split(' ') : []; }
  // One form for singular and plural: "yields" and "yield", "commodities" and "commodity".
  function one(w) {
    if (w === 'news') return w;
    if (w.length > 4 && /ies$/.test(w)) return w.slice(0, -3) + 'y';
    if (w.length > 3 && /s$/.test(w) && !/(ss|us|[sx]is)$/.test(w)) return w.slice(0, -1);
    return w;
  }
  // The words that count. A search made only of filler words keeps them all.
  function words(q) {
    var all = split(q), kept = all.filter(function (w) { return !FILLER[w]; });
    return kept.length ? kept : all;
  }
  // How well a typed word fits a word on file, 0 to 1. A word still being typed
  // ("volat") fits from three letters, or from `from` letters.
  function fit(q, w, from) {
    var s = one(q);
    if (q === w || s === one(w)) return 1;
    if (s.length >= (from || 3) && w.indexOf(s) === 0) return 0.85;
    if (/[^\x00-\x7f]/.test(s) && w.indexOf(s) >= 0) return 0.85; // Chinese and Japanese put no spaces between words
    if (w.length > 3 && q.indexOf(w) === 0 && q.length - w.length < 4) return 0.7; // "spending", "spend"
    return 0;
  }
  function best(q, list, from) {
    var top = 0;
    for (var i = 0; i < list.length && top < 1; i++) top = Math.max(top, fit(q, list[i], from));
    return top;
  }

  // ---- Pages ----------------------------------------------------------------
  // A page is { label, alias, group, blurb }. Name words weigh most.
  var FIELDS = [['label', 1], ['alias', 0.8], ['group', 0.45], ['blurb', 0.35]];
  function pageIndex(pages) {
    return pages.map(function (p) {
      return { page: p, name: fold(p.label), also: ' ' + fold(p.alias) + ' ', f: FIELDS.map(function (f) { return split(p[f[0]]); }) };
    });
  }
  function rowFit(row, q) {
    var top = 0;
    // One or two letters are only matched against the start of a page's name.
    for (var i = 0; i < FIELDS.length; i++) top = Math.max(top, FIELDS[i][1] * best(q, row.f[i], i ? 3 : 1));
    return top;
  }
  // [{ page, score }] best first. A word few pages use says more than one most
  // pages use, and a page that covers every typed word beats one that covers some.
  function findPages(index, q) {
    var ws = words(q), whole = ws.join(' '), typed = fold(q);
    if (!ws.length) return [];
    var fits = index.map(function (r) { return ws.map(function (w) { return rowFit(r, w); }); });
    var weight = ws.map(function (w, k) {
      var n = fits.filter(function (f) { return f[k] > 0; }).length;
      return Math.log((index.length + 1) / (n + 0.5));
    });
    var total = weight.reduce(function (a, b) { return a + b; }, 0) || 1;
    var out = [];
    index.forEach(function (r, i) {
      var got = 0, seen = 0;
      ws.forEach(function (w, k) { got += weight[k] * fits[i][k]; if (fits[i][k]) seen++; });
      if (!seen) return;
      var score = got / total * (seen / ws.length);
      if (r.name === typed || r.name === whole) score = 1.5;
      else if (whole.length > 1 && (' ' + r.name + ' ').indexOf(' ' + whole + ' ') >= 0) score += 0.4;
      else if (whole.length > 1 && r.also.indexOf(' ' + whole + ' ') >= 0) score += 0.25;
      out.push({ page: r.page, score: score, i: i });
    });
    out.sort(function (a, b) { return (b.score - a.score) || (a.i - b.i); });
    // Weak matches only matter when there is nothing better.
    return out.filter(function (x) { return x.score >= out[0].score * 0.35; });
  }

  // ---- Stocks and themes ----------------------------------------------------
  // How well a stock fits: its ticker, then its company name, then its industry.
  function stockScore(symbol, name, industry, q) {
    var typed = fold(q), sym = fold(symbol), ws = words(q);
    if (!typed) return 0;
    if (typed === sym) return 2;
    if (sym.indexOf(typed) === 0) return 1.3;
    var names = split(name), field = split(industry), first = names[0] || '';
    if (typed === first || typed === fold(name)) return 1.2;
    if (ws.every(function (w) { return best(w, names, 2) >= 0.85; })) return 0.9;
    if (ws.every(function (w) { return best(w, field) >= 0.85; })) return 0.4;
    // "nvda earnings", "tesla news": the company is one of the words.
    return ws.length > 1 && ((sym.length > 2 && ws.indexOf(sym) >= 0) || (first.length > 2 && ws.indexOf(first) >= 0)) ? 0.6 : 0;
  }
  function textScore(label, sub, q) {
    var ws = words(q), a = split(label), b = split(sub);
    if (!ws.length) return 0;
    if (fold(label) === fold(q)) return 1.2;
    if (ws.every(function (w) { return best(w, a) >= 0.85; })) return 0.75;
    return ws.every(function (w) { return Math.max(best(w, a), best(w, b)) >= 0.85; }) ? 0.3 : 0;
  }

  // Every typed word is somewhere in the text, from its first letter on (the sidebar filter).
  function has(text, q) {
    var ws = words(q), list = split(text);
    return ws.every(function (w) { return best(w, list, 1) > 0; });
  }
  // Letters added, dropped or swapped between two words, up to `max`.
  function slips(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var row = [], i, j;
    for (j = 0; j <= b.length; j++) row[j] = j;
    for (i = 1; i <= a.length; i++) {
      var last = row[0]; row[0] = i;
      for (j = 1; j <= b.length; j++) {
        var was = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
        last = was;
      }
    }
    return row[b.length];
  }
  // Used only when nothing fits: a typing slip in a longer word ("comodities").
  function close(text, q) {
    var ws = words(q), list = split(text);
    return ws.some(function (w) { return w.length > 4; }) && ws.every(function (w) {
      var max = w.length > 7 ? 2 : w.length > 4 ? 1 : 0;
      return list.some(function (x) { return fit(w, x) || (max && x[0] === w[0] && slips(w, x, max) <= max); });
    });
  }
  return { pageIndex: pageIndex, findPages: findPages, stockScore: stockScore, textScore: textScore, has: has, close: close, words: words };
}
