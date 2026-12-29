// lib/mcp/app-cards-client.mjs — the browser code inside the MCP Apps cards
// (lib/mcp/apps.mjs, 2026-12-22). Pasted into each card's HTML with
// Function.prototype.toString(), so it stays ES5, self-contained and free of
// outside names (comments included are fine; backticks are not used).
//
// The card is a sandboxed iframe the chat app draws under a tool answer. It
// talks only to its parent window with JSON-RPC 2.0 messages (the MCP Apps
// extension, io.modelcontextprotocol/ui): ui/initialize, then
// ui/notifications/initialized; the app then sends the tool's result
// (ui/notifications/tool-result) and the card draws it. The card makes no
// network request, calls no tool and opens no link. Every value from the
// result is written with textContent or as an SVG number, never as HTML.

export function mingstreetCards(kind) {
  var root = document.getElementById("app");
  var nextId = 1;
  var initId = null;
  var lastResult = null;

  function send(msg) { window.parent.postMessage(msg, "*"); }
  function request(method, params) { var id = nextId++; send({ jsonrpc: "2.0", id: id, method: method, params: params }); return id; }
  function notify(method, params) { send({ jsonrpc: "2.0", method: method, params: params || {} }); }

  // ---- small DOM helpers -----------------------------------------------------
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function add(parent, child) { if (child) parent.appendChild(child); return child; }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function num(v) { return typeof v === "number" && isFinite(v); }
  function money(v, sign) {
    if (!num(v)) return "n/a";
    var a = Math.abs(v);
    // Whole dollars from $1,000 up; cents below unless the amount is whole.
    var s = a >= 1000 ? Math.round(a).toLocaleString("en-US") : (Math.round(a * 100) / 100).toFixed(a === Math.round(a) ? 0 : 2);
    return (v < 0 ? "-" : sign && v > 0 ? "+" : "") + "$" + s;
  }
  function pct(v, sign, digits) {
    if (!num(v)) return "n/a";
    var d = digits == null ? 1 : digits;
    var f = Math.pow(10, d);
    return (sign && v > 0 ? "+" : "") + (Math.round(v * f) / f) + "%";
  }
  function share(p) { return num(p) ? Math.round(p * 1000) / 10 + "%" : "n/a"; }
  function tone(v) { return !num(v) || v === 0 ? "" : v > 0 ? "up" : "down"; }
  function kv(parent, label, value, cls) {
    var row = add(parent, el("div", "kv"));
    add(row, el("span", "k", label));
    add(row, el("span", "v" + (cls ? " " + cls : ""), value));
    return row;
  }
  function footer(sc) {
    var f = el("p", "foot");
    var bits = [];
    if (sc && sc.as_of) bits.push("Data as of " + String(sc.as_of).replace("T", " ").slice(0, 16) + " UTC");
    bits.push(kind === "gameday" ? "Mingstreet Sports · Paper picks only" : "Mingstreet research, not investment advice");
    f.textContent = bits.join(" · ");
    return f;
  }
  function warnings(sc) {
    var w = sc && sc.warnings;
    if (!w || !w.length) return null;
    var box = el("ul", "warn");
    for (var i = 0; i < w.length && i < 3; i++) add(box, el("li", null, String(w[i]).slice(0, 240)));
    return box;
  }
  function note(text) { clear(root); add(root, el("p", "muted", text)); size(); }

  // ---- size and theme ----------------------------------------------------------
  var lastH = 0;
  function size() {
    var h = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (h && h !== lastH) { lastH = h; notify("ui/notifications/size-changed", { width: Math.ceil(document.documentElement.scrollWidth), height: h }); }
  }
  function applyContext(ctx) {
    if (!ctx || typeof ctx !== "object") return;
    if (ctx.theme === "dark" || ctx.theme === "light") document.documentElement.setAttribute("data-theme", ctx.theme);
    var vars = ctx.styles && ctx.styles.variables;
    if (vars && typeof vars === "object") {
      for (var k in vars) {
        if (Object.prototype.hasOwnProperty.call(vars, k) && /^--[a-z0-9-]{1,60}$/.test(k) && typeof vars[k] === "string" && vars[k].length < 200) {
          document.documentElement.style.setProperty(k, vars[k]);
        }
      }
    }
  }

  // ---- the price chart (get_price_history) -------------------------------------
  var SVG = "http://www.w3.org/2000/svg";
  function svg(tag, attrs) {
    var e = document.createElementNS(SVG, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, String(attrs[k]));
    return e;
  }
  function linePath(vals, x0, w, y0, h, lo, hi) {
    var d = "", n = vals.length, span = hi - lo || 1;
    for (var i = 0; i < n; i++) {
      if (!num(vals[i])) continue;
      var x = x0 + (n === 1 ? w / 2 : (i * w) / (n - 1));
      var y = y0 + h - ((vals[i] - lo) / span) * h;
      d += (d ? " L" : "M") + Math.round(x * 10) / 10 + " " + Math.round(y * 10) / 10;
    }
    return d;
  }
  function renderPrice(sc) {
    var r = sc.results || {};
    var bars = (r.bars || []).filter(function (b) { return b && num(b.c); });
    clear(root);
    var head = add(root, el("div", "head"));
    add(head, el("h1", null, (r.ticker || "") + " price"));
    add(head, el("span", "tag", (r.interval === "30m" ? "30-minute" : "Daily") + " · " + bars.length + " bars"));
    if (bars.length < 2) { add(root, el("p", "muted", "Not enough bars to draw a chart.")); add(root, footer(sc)); return; }
    var closes = bars.map(function (b) { return b.c; });
    var last = closes[closes.length - 1], first = closes[0];
    var hi = Math.max.apply(null, bars.map(function (b) { return num(b.h) ? b.h : b.c; }));
    var lo = Math.min.apply(null, bars.map(function (b) { return num(b.l) ? b.l : b.c; }));
    var chg = first ? ((last - first) / first) * 100 : null;
    var stats = add(root, el("div", "stats"));
    var big = add(stats, el("div", "big"));
    add(big, el("span", "price", money(last)));
    add(big, el("span", "chg " + tone(chg), pct(chg, true) + " over the window"));
    kv(stats, "High", money(hi));
    kv(stats, "Low", money(lo));
    var avgN = r.interval === "30m" ? 0 : closes.length >= 200 ? 200 : closes.length >= 50 ? 50 : 0;
    var avg = [];
    if (avgN) {
      var sum = 0;
      for (var i = 0; i < closes.length; i++) {
        sum += closes[i];
        if (i >= avgN) sum -= closes[i - avgN];
        avg.push(i >= avgN - 1 ? sum / avgN : null);
      }
      var lastAvg = avg[avg.length - 1];
      kv(stats, avgN + "-day average", money(lastAvg) + (num(lastAvg) && lastAvg ? " (" + pct(((last - lastAvg) / lastAvg) * 100, true) + " away)" : ""));
    }
    var W = 600, H = 190, pad = 6;
    var span = hi - lo || 1;
    var s = svg("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": (r.ticker || "") + " closes from " + (bars[0].t || "") + " to " + (bars[bars.length - 1].t || ""), preserveAspectRatio: "none", "class": "chart" });
    for (var g = 0; g <= 3; g++) s.appendChild(svg("line", { x1: 0, x2: W, y1: pad + ((H - 2 * pad) * g) / 3, y2: pad + ((H - 2 * pad) * g) / 3, "class": "grid" }));
    if (avgN) s.appendChild(svg("path", { d: linePath(avg, 0, W, pad, H - 2 * pad, lo, lo + span), "class": "avg" }));
    s.appendChild(svg("path", { d: linePath(closes, 0, W, pad, H - 2 * pad, lo, lo + span), "class": "line " + tone(chg) }));
    add(root, s);
    var axis = add(root, el("div", "axis"));
    add(axis, el("span", null, String(bars[0].t || "").slice(0, 16)));
    if (avgN) add(axis, el("span", "legend", "Line: close · dashed: " + avgN + "-day average"));
    add(axis, el("span", null, String(bars[bars.length - 1].t || "").slice(0, 16)));
    add(root, warnings(sc));
    add(root, footer(sc));
  }

  // ---- the position check (evaluate_position) ----------------------------------
  function renderPosition(sc) {
    var r = sc.results || {};
    var p = r.position || {}, v = r.verdict || {}, o = r.odds || {}, ex = r.exit_plan || {};
    clear(root);
    var head = add(root, el("div", "head"));
    var what = p.kind === "shares"
      ? (p.shares != null ? p.shares : p.quantity != null ? p.quantity : "") + " shares of " + (p.symbol || "")
      : (p.contracts != null ? p.contracts + " " : "") + (p.symbol || "") + " " + (p.strike != null ? p.strike + " " : "") + (p.kind || "") + (p.contracts === 1 ? "" : "s") + (p.expiry ? ", expires " + p.expiry : "");
    add(head, el("h1", null, what));
    if (v.verdict) add(head, el("span", "pill " + String(v.verdict).replace(/[^a-z]/g, ""), String(v.verdict).toUpperCase() + (num(v.score) ? " · " + (v.score > 0 ? "+" : "") + v.score : "")));
    var shares = p.kind === "shares";
    var stats = add(root, el("div", "stats"));
    // Options carry P/L at the mid; shares carry one P/L at the stock price.
    var pnl = shares ? p.pnl_usd : p.pnl_mid_usd, pnlPct = shares ? p.pnl_pct : p.pnl_mid_pct;
    kv(stats, shares ? "P/L" : "P/L at the mid", money(pnl, true) + (num(pnlPct) ? " (" + pct(pnlPct, true) + ")" : ""), tone(pnl));
    if (num(p.pnl_if_sold_usd)) kv(stats, "If sold at the bid", money(p.pnl_if_sold_usd, true) + (num(p.pnl_if_sold_pct) ? " (" + pct(p.pnl_if_sold_pct, true) + ")" : ""), tone(p.pnl_if_sold_usd));
    if (num(p.spot)) kv(stats, "Stock", money(p.spot) + (num(p.days_to_expiry) ? " · " + p.days_to_expiry + " days left" : ""));
    if (shares && num(p.cost_per_share)) kv(stats, "Your cost", money(p.cost_per_share) + (num(p.value_usd) ? " · worth " + money(p.value_usd) : ""));
    if (num(o.breakeven_at_expiry_on_your_cost)) kv(stats, "Breakeven at expiry", money(o.breakeven_at_expiry_on_your_cost) + (num(o.move_needed_pct) ? " (needs " + pct(o.move_needed_pct, true) + ")" : ""));
    if (num(o.chance_past_your_breakeven_at_expiry_pct)) kv(stats, "Market odds past breakeven", pct(o.chance_past_your_breakeven_at_expiry_pct, false));
    if (num(o.chance_above_your_cost_in_30d_pct)) kv(stats, "Market odds above your cost", pct(o.chance_above_your_cost_in_30d_pct, false) + " in 30 days" + (num(o.chance_above_your_cost_in_90d_pct) ? ", " + pct(o.chance_above_your_cost_in_90d_pct, false) + " in 90" : ""));
    var lists = add(root, el("div", "cols"));
    function reasons(title, items, cls) {
      if (!items || !items.length) return;
      var box = add(lists, el("div", "col"));
      add(box, el("h2", cls, title));
      var ul = add(box, el("ul"));
      for (var i = 0; i < items.length && i < 5; i++) add(ul, el("li", null, String(items[i]).slice(0, 220)));
    }
    reasons("For holding", v.reasons_for, "up");
    reasons("Against", v.reasons_against, "down");
    var scn = r.scenarios;
    if (scn && scn.stock_prices && !scn.rows && scn.pnl_usd && scn.pnl_usd.length) {
      // Shares: one P/L per stock price, no dates.
      add(root, el("h2", null, "P/L by stock price"));
      var st = add(root, el("table", "grid"));
      var sh = add(add(st, el("thead")), el("tr"));
      add(sh, el("th", null, "Stock"));
      for (var si = 0; si < scn.stock_prices.length && si < 9; si++) add(sh, el("th", null, money(scn.stock_prices[si])));
      var sr = add(add(st, el("tbody")), el("tr"));
      add(sr, el("th", null, "P/L"));
      for (var sj = 0; sj < scn.stock_prices.length && sj < 9; sj++) add(sr, el("td", tone(scn.pnl_usd[sj]), money(scn.pnl_usd[sj], true)));
    }
    if (scn && scn.stock_prices && scn.rows && scn.rows.length) {
      add(root, el("h2", null, "P/L by stock price and date"));
      var t = add(root, el("table", "grid"));
      var tr = add(add(t, el("thead")), el("tr"));
      add(tr, el("th", null, "Date"));
      for (var i = 0; i < scn.stock_prices.length && i < 9; i++) add(tr, el("th", null, money(scn.stock_prices[i])));
      var tb = add(t, el("tbody"));
      for (var j = 0; j < scn.rows.length && j < 8; j++) {
        var row = scn.rows[j], rr = add(tb, el("tr"));
        add(rr, el("th", null, (row.date || "") + (num(row.days_to_expiry) ? " (" + row.days_to_expiry + "d)" : "")));
        for (var k = 0; k < scn.stock_prices.length && k < 9; k++) {
          var val = row.pnl_usd ? row.pnl_usd[k] : null;
          add(rr, el("td", tone(val), money(val, true)));
        }
      }
    }
    var plan = [];
    if (ex.profit_target && num(ex.profit_target.option_price)) plan.push("Target " + money(ex.profit_target.option_price) + (num(ex.profit_target.gain_pct) ? " (" + pct(ex.profit_target.gain_pct, true, 0) + ")" : ""));
    if (ex.stop && num(ex.stop.option_price)) plan.push("Stop " + money(ex.stop.option_price) + (num(ex.stop.loss_pct) ? " (" + pct(ex.stop.loss_pct, true, 0) + ")" : ""));
    // Shares: the plan is a stock price, with the move from here.
    if (ex.profit_target && !num(ex.profit_target.option_price) && num(ex.profit_target.stock_price)) plan.push("Target " + money(ex.profit_target.stock_price) + (num(ex.profit_target.gain_from_here_pct) ? " (" + pct(ex.profit_target.gain_from_here_pct, true) + " from here)" : ""));
    if (ex.stop && !num(ex.stop.option_price) && num(ex.stop.stock_price)) plan.push("Stop " + money(ex.stop.stock_price) + (num(ex.stop.loss_from_here_pct) ? " (" + pct(ex.stop.loss_from_here_pct, true) + " from here)" : ""));
    if (plan.length) add(root, el("p", "plan", "Exit plan: " + plan.join(" · ")));
    if (ex.time_stop && ex.time_stop.rule) add(root, el("p", "small", (ex.time_stop.date ? ex.time_stop.date + ": " : "") + String(ex.time_stop.rule).slice(0, 200)));
    if (v.rule) add(root, el("p", "muted small", String(v.rule).slice(0, 300)));
    add(root, warnings(sc));
    add(root, footer(sc));
  }

  // ---- game day (sports_game_day) ---------------------------------------------
  function teamsOf(matchup) {
    var m = String(matchup || "").split(/\s+(?:@|vs\.?)\s+/i);
    return m.length === 2 ? [m[0], m[1]] : [];
  }
  function renderGameDay(sc) {
    var r = sc.results || {};
    var games = r.report || [];
    clear(root);
    var head = add(root, el("div", "head"));
    add(head, el("h1", null, String(r.sport || "").toUpperCase() + " game day" + (r.day ? " · " + r.day : "")));
    var nGames = r.total_games != null ? r.total_games : games.length;
    add(head, el("span", "tag", nGames + (nGames === 1 ? " game" : " games")));
    if (!games.length) add(root, el("p", "muted", "No games on this day."));
    for (var i = 0; i < games.length && i < 12; i++) {
      var g = games[i], od = g.odds || {};
      var card = add(root, el("section", "game"));
      var top = add(card, el("div", "gtop"));
      add(top, el("h2", null, g.matchup || ""));
      add(top, el("span", "tag", g.start_et || ""));
      var ml = od.moneyline || {};
      var lines = [];
      var codes = teamsOf(g.matchup);
      for (var c = 0; c < codes.length; c++) {
        var side = ml[codes[c].toLowerCase()];
        if (side && side.american) lines.push(codes[c] + " " + side.american + (num(side.books_no_vig) ? " (" + share(side.books_no_vig) + ")" : ""));
      }
      if (ml.draw && ml.draw.american) lines.push("Draw " + ml.draw.american);
      if (od.spread && od.spread.line) lines.push("Spread " + od.spread.line);
      if (od.total && od.total.line != null) lines.push("Total " + od.total.line);
      if (lines.length) add(card, el("p", "odds", lines.join(" · ")));
      var leanText = null;
      if (od.lean && od.lean.bet) leanText = "Lean: " + od.lean.bet + (num(od.lean.gap_pts) ? " (" + od.lean.gap_pts + " points over the books)" : "");
      else {
        var rs = (g.reasons && g.reasons.odds) || [];
        for (var q = 0; q < rs.length; q++) if (/^No lean/.test(String(rs[q]))) { leanText = String(rs[q]).slice(0, 200); break; }
      }
      if (leanText) add(card, el("p", od.lean ? "lean" : "muted small", leanText));
      var av = g.availability || {}, outs = [];
      for (var t in av) {
        if (!Object.prototype.hasOwnProperty.call(av, t) || !av[t]) continue;
        var o = av[t].out || [], qs = av[t].questionable || [];
        var names = [];
        for (var a = 0; a < o.length && a < 4; a++) names.push((o[a].name || "") + " (out)");
        for (var b = 0; b < qs.length && b < 3; b++) names.push((qs[b].name || "") + " (" + String(qs[b].status || "questionable").toLowerCase() + ")");
        if (names.length) outs.push(t.toUpperCase() + ": " + names.join(", "));
      }
      if (outs.length) add(card, el("p", "small", outs.join(" · ")));
      var w = g.weather;
      // The tracked read sends rain_chance and alert names; the older read precip_chance.
      var rain = w ? (num(w.rain_chance) ? w.rain_chance : w.precip_chance) : null;
      var alerts = w && w.alerts && w.alerts.length ? w.alerts : [];
      if (w && w.where !== "indoors" && w.where !== "dome" && (num(w.temp_f) || num(w.wind_mph) || num(rain) || alerts.length)) {
        var wb = [];
        if (num(w.temp_f)) wb.push(Math.round(w.temp_f) + "°F");
        if (num(w.wind_mph)) wb.push("wind " + Math.round(w.wind_mph) + " mph");
        if (num(rain) && rain >= 20) wb.push(Math.round(rain) + "% rain or snow");
        if (w.condition) wb.push(String(w.condition));
        if (wb.length) add(card, el("p", "small", "Weather: " + wb.join(", ")));
        if (alerts.length) add(card, el("p", "small down", "Weather alert: " + alerts.slice(0, 2).map(function (x) { return String(x).slice(0, 60); }).join(", ")));
      }
    }
    if (games.length > 12) add(root, el("p", "muted", "And " + (games.length - 12) + " more games in the answer."));
    if (r.next_offset != null) add(root, el("p", "muted small", "More games: ask for the next page."));
    add(root, warnings(sc));
    add(root, footer(sc));
  }

  var RENDER = { price: renderPrice, position: renderPosition, gameday: renderGameDay };

  function render(result) {
    lastResult = result;
    var sc = result && result.structuredContent;
    if (!sc || typeof sc !== "object") { note("This answer has no data to draw. The text answer above has it all."); return; }
    if (result.isError || sc.error) { note("The tool answered with an error: " + String((sc.error && sc.error.message) || "unknown").slice(0, 200)); return; }
    try { (RENDER[kind] || renderPrice)(sc); } catch (e) { note("This card could not draw the answer. The text answer has it all."); }
    size();
  }

  window.addEventListener("message", function (ev) {
    if (ev.source !== window.parent) return;
    var m = ev.data;
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") return;
    if (m.id != null && m.id === initId && !m.method) {
      if (m.result) applyContext(m.result.hostContext);
      notify("ui/notifications/initialized", {});
      return;
    }
    if (m.method === "ui/notifications/tool-result") { render(m.params); return; }
    if (m.method === "ui/notifications/tool-cancelled") { note("The tool call was cancelled."); return; }
    if (m.method === "ui/notifications/host-context-changed") { applyContext(m.params); if (lastResult) size(); return; }
    // Requests from the app (ping, ui/resource-teardown): nothing to clean up.
    if (m.id != null && m.method) send({ jsonrpc: "2.0", id: m.id, result: {} });
  });
  if (typeof ResizeObserver === "function") new ResizeObserver(function () { size(); }).observe(document.body);
  initId = request("ui/initialize", { appInfo: { name: "mingstreet-cards", version: "1" }, appCapabilities: {}, protocolVersion: "2026-01-26" });
}
