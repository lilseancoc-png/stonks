// Serialized by render.mjs. Use the server's tier, never a rounded percentage,
// to decide which standard lines qualify. Other markets have different payouts.
export function nbaRankings({ escape: esc, pct, odds, playerLink, logo, aiNoteHtml, time, selectHtml, quickTabs, lists, tiers }) {
  const notes = {
    goblin: 'Lower payout. Check the multiplier in the app.',
    demon: 'Higher payout. Check the multiplier in the app.',
    outlier_book: 'Prices far from consensus. Verify the current line.',
  };
  // Keep a just-below value from rounding up to the displayed cutoff.
  const chance = p => p < 0.577 && p >= 0.5765 ? (100 * p).toFixed(2) + '%' : pct(p);
  function verdict(key, rows) {
    if (!rows.length) return { tag: 'No lines', note: key === 'player' ? 'No standard lines to rank.' : '' };
    if (key === 'player') {
      const count = rows.filter(p => p.tier === 'clears').length;
      const covered = rows.filter(p => p.book_count >= 3 && Number.isFinite(p.chance));
      const top = covered.length ? Math.max(...covered.map(p => p.chance)) : null;
      const basis = '57.7% break-even · 2 picks at 3×';
      if (count) return { tag: count + (count === 1 ? ' qualifies' : ' qualify'), positive: true, note: basis };
      if (!covered.length) return { tag: 'Pass', note: 'Need prices from at least 3 books.' };
      return { tag: 'Pass', note: 'Best ' + chance(top) + (rows.length > covered.length ? ' (3+ books)' : '') + ' · ' + basis };
    }
    if (notes[key]) return { tag: '', note: notes[key] };
    const count = rows.filter(p => p.tier === 'better_than_fair').length;
    return { tag: count ? count + ' above fair' : 'Prices only', positive: !!count, note: 'Odds compared with other books’ fair prices.' };
  }

  function metrics(p) {
    const standard = p.list === 'player';
    const book = p.book_name || p.book || '';
    const limited = standard && p.book_count < 3;
    const pickem = p.price_kind === 'pickem';
    const price = p.price != null && !pickem;
    const value = price ? odds(p.price) : chance(p.chance);
    const label = standard ? (p.tier === 'clears' ? 'Qualifies' : limited ? 'Needs 3 books' : 'Below target')
      : (tiers[p.tier]?.[0] || 'Est. chance');
    const flags = [p.injury?.status, p.stale_risk && p.tier !== 'check_line' && 'Check line',
      p.price_assumed && p.tier !== 'price_assumed' && 'Price assumed'].filter(Boolean);
    const detail = [(price || pickem) && book, pickem && p.need != null && pct(p.need) + ' needed',
      !price && p.push > 0 && 'Excl. ties', standard && p.book_count && p.book_count + (p.book_count === 1 ? ' book' : ' books')].filter(Boolean);
    return { value, label, detail, flags };
  }

  function row(p) {
    const { value, label, detail, flags } = metrics(p);
    const person = p.player_id && p.player_name;
    const headline = person ? playerLink('nba', p, p.stat && Number.isFinite(p.line) ? { stat: p.stat, side: p.side, threshold: p.line } : null, 'nb-mini')
      : '<b class="nb-rank-game">' + (p.team ? logo(p.team) : (p.matchup || '').split(' @ ').map(logo).join('')) + esc(p.label) + '</b>';
    const prop = person ? (p.side === 'under' ? 'Under ' : 'Over ') + p.line + ' ' + (p.stat_short || p.stat_label || p.stat) : '';
    const matchup = [p.matchup, p.start_utc && time(p.start_utc)].filter(Boolean).join(' · ');
    const why = (p.why || []).map(w => '<li>' + esc(w) + '</li>').join('');
    const analysis = aiNoteHtml(p.ai_note) + (why ? '<ul>' + why + '</ul>' : '');
    const positive = p.tier === 'clears' || p.tier === 'better_than_fair';
    return '<li class="sp-bb-item"><div class="nb-rank-line"><div class="nb-rank-name">' + headline +
      '<div class="nb-rank-desc">' + (prop ? '<strong>' + esc(prop) + '</strong>' : '') +
      flags.map(f => '<span class="sp-tag sp-tag-tough">' + esc(f) + '</span>').join('') +
      '<small>' + esc(matchup) + '</small></div></div>' +
      '<div class="nb-rank-value' + (positive ? ' is-good' : '') + '"><b>' + esc(value) + '</b><span>' + esc(label) + '</span>' +
      (detail.length ? '<small>' + detail.map(text => '<span>' + esc(text) + '</span>').join('<span class="nb-long"> · </span>') + '</small>' : '') + '</div></div>' +
      (analysis ? '<details class="nb-rank-why"><summary>Details</summary>' + analysis + '</details>' : '') + '</li>';
  }

  function group(key, title, rows, filter) {
    const { tag, positive, note } = verdict(key, rows);
    const shown = Math.max(3, rows.filter(p => p.tier === 'clears').length);
    const more = rows.length - shown;
    const ordered = a => '<ol class="sp-bb-ol">' + a.map(row).join('') + '</ol>';
    return '<section class="sp-bb-list" data-sp-bb-group="' + key + '"' + (filter !== 'all' && filter !== key ? ' hidden' : '') + '>' +
      '<h4>' + esc(title) + (tag ? '<span class="nb-rank-tag' + (positive ? ' is-good' : '') + '">' + esc(tag) + '</span>' : '') + '</h4>' +
      (note ? '<p class="sp-muted">' + esc(note) + '</p>' : '') +
      (rows.length ? ordered(rows.slice(0, shown)) : '') +
      (more > 0 ? '<details class="nb-rank-rest"><summary><span>Show ' + more + ' more</span><span>Show less</span></summary>' + ordered(rows.slice(shown)) + '</details>' : '') + '</section>';
  }

  function render(B, filter = 'all', back, record, warnings) {
    const active = lists.filter(([key]) => key === 'player' || key === filter || B.lists?.[key]?.length);
    const options = [['all', 'All markets'], ...active.map(([key, title]) => [key, title])];
    const quick = [['all', 'All'], ['player', 'PrizePicks'], ['moneyline', 'Moneylines']].filter(([key]) => options.some(([k]) => k === key));
    const controls = quickTabs('Market', quick, filter, selectHtml('data-sp-bb-list', 'Market', options, filter));
    return '<div class="nb-rankings"><div class="nb-rank-tools">' + controls +
      '<span class="sp-muted">' + esc(B.date) + ' · ' + esc(time(B.generated_utc)) + '</span>' + back +
      '<button type="button" class="sp-retry" data-sp-bb-copy>Copy summary</button><span role="status" data-sp-bb-copied></span></div>' +
      warnings + '<div class="sp-bb-grid">' + active.map(([key, title]) => group(key, title, B.lists?.[key] || [], filter)).join('') + '</div>' +
      '<details class="nb-rank-method"><summary>Track record &amp; method</summary>' +
      '<p>Standard PrizePicks lines qualify when the lowest estimate from 3 or more books reaches 57.7%. With fewer books, we show the median for reference. Estimates exclude ties and the books’ margin.</p>' +
      '<p>Goblin and Demon payouts vary. Sportsbook prices use a separate comparison against fair odds. Rankings are estimates, not guarantees.</p>' + record + '</details></div>';
  }

  // Copy the same decision and short list the reader sees, without the older
  // "best of today" headline or paragraphs from the API's full research export.
  function summary(B, filter = 'all') {
    const lines = ['NBA rankings · ' + B.date];
    if (B.injuries && B.injuries !== 'ok') lines.push('Injury report unavailable.');
    for (const [key, title] of lists) {
      if (filter !== 'all' && key !== filter) continue;
      const rows = B.lists?.[key] || [], { tag, note } = verdict(key, rows);
      if (!rows.length && filter === 'all' && key !== 'player') continue;
      lines.push([title, tag, key === 'player' && note].filter(Boolean).join(' · '));
      const leading = key === 'player' ? rows.filter(p => p.tier === 'clears') : rows.slice(0, 1);
      for (const p of leading) {
        const m = metrics(p);
        const book = p.book_name || p.book;
        const name = book && p.label.endsWith(' at ' + book) ? p.label.slice(0, -book.length - 4) : p.label;
        lines.push([name, m.value, ...m.detail, m.label, ...m.flags].filter(Boolean).join(' · '));
      }
    }
    return lines.join('\n');
  }
  return { render, summary };
}
