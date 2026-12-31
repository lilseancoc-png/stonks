// Additional NBA plays use the exact, pre-screened offers returned by
// nbaSlateComparisons. The two issued picks and their settlement stay intact.
// Serialized by render.mjs so a saved board and a new scan use the same rules.
export function nbaPlays({ escape: esc, label, playerLink, hitDistribution, league, add }) {
  const pct = p => (100 * p).toFixed(1) + '%';
  const L = () => league('nba');
  const dayKey = day => (L().nbaStatPicker === 'opportunity' ? 'opportunity_' : '') + day;
  const isoTime = value => Date.parse(value);
  const key = p => [p.game_id,p.player_id,p.stat].join('|');
  const valid = p => Number.isFinite(p) && p > .5 && p <= 1;
  // A fresh market consensus alone is insufficient. Every contributing
  // book must favor the side. Ignore duplicate sides of the same market.
  function rank(props, games, day, focused, now) {
    const slate = props?.slates?.find(s => s.day === (focused ? 'opportunity_' : '') + day);
    if (!slate || !props.sources?.lineups || props.saved?.old || props.sources.lines?.state !== 'ok') return [];
    const future = new Map(games.filter(g => g.day === day && g.status === 'scheduled' && !g.time_tbd && isoTime(g.start_utc) > now).map(g => [g.game_id,g]));
    const seen = new Set();
    return (slate.offers || []).filter(p => {
      const g = future.get(p.game_id);
      return g && p.player_id && p.offer_id && p.team && [g.home_team,g.away_team].includes(p.team) &&
        p.offer_type === 'standard' && p.risk === false && p.stat && (!focused || ['assists','rebounds'].includes(p.stat)) &&
        ['over','under'].includes(p.side) && Number.isFinite(p.threshold) && valid(p.low) &&
        isoTime(p.start_utc) > now && isoTime(p.expires_utc) > now;
    }).sort((a,b) => b.low-a.low || a.offer_id.localeCompare(b.offer_id))
      .filter(p => !seen.has(key(p)) && seen.add(key(p)));
  }
  function extras(pool,gameId,issued) {
    const featured = new Set(issued.map(key));
    return pool.filter(p => p.game_id === gameId && !featured.has(key(p)));
  }
  // Each size uses the strongest remaining standard line per game. Avoid
  // same-game dependence, duplicate players, and weaker filler legs. The
  // 54% shortlist threshold is a filter only. No payout is inferred.
  function combinations(pool) {
    const games = new Set(), players = new Set(), teams = new Set(), picks = [], rows = [];
    for (const p of pool) {
      if (p.low < .54 || games.has(p.game_id) || players.has(p.player_id) || teams.has(p.team)) continue;
      games.add(p.game_id); players.add(p.player_id); teams.add(p.team); picks.push(p);
      if (picks.length >= 3) rows.push({ picks:picks.slice(), id:picks.map(x => x.offer_id).join('.'),
        dist:hitDistribution(picks.map(x => x.low)), expires:Math.min(...picks.map(x => isoTime(x.expires_utc))) });
      if (picks.length === 6) break;
    }
    return rows;
  }
  function evaluate(row, multipliers) {
    const n = row.picks.length;
    const tiers = [n,n-1,n-2].map(k => Number(multipliers[k] || 0));
    if (tiers.some(m => !Number.isFinite(m) || m < 0 || m > 100000) ||
        tiers[0] <= 1 || tiers[0] < tiers[1] || tiers[1] < tiers[2] || !tiers[1]) return null;
    const gross = tiers.reduce((sum,m,i) => sum + m*row.dist[n-i],0);
    return { net:gross-1, positive:gross > 1 + 1e-9 };
  }

  function poolFor(day) {
    const l = L();
    return l.propsErr ? [] : rank(l.props, l.board?.games || [], day, l.nbaStatPicker === 'opportunity', Date.now());
  }
  function line(p, button) {
    return '<div class="nb-offer"><div>' + playerLink('nba',p,p) + '<small>' + esc(String(p.team).toUpperCase()) +
      ' · ' + (p.side === 'over' ? 'Over ' : 'Under ') + esc(p.threshold) + ' ' + esc(label(p.stat)) + '</small></div>' +
      '<strong>' + pct(p.low) + '</strong>' + button + '</div>';
  }
  function more(g, issued) {
    const others = extras(poolFor(g.day),g.game_id,issued);
    if (!others.length) return '';
    const render = p => line(p,'<button type="button" class="sp-btn" data-nb-extra="' + esc(p.offer_id) +
      '" data-day="' + g.day + '" aria-label="Add ' + esc(p.player_name + ' ' + label(p.stat)) + ' to Pick Builder">+</button>');
    return '<section class="nb-offers"><h4>More plays · ' + others.length + '</h4><p class="sp-note">Lowest fair chance across books. Each line cleared 50%. Tracked pair stays separate.</p>' +
      others.slice(0,3).map(render).join('') + (others.length > 3 ? '<details><summary>Show ' + (others.length-3) + ' more</summary>' +
      others.slice(3).map(render).join('') + '</details>' : '') + '<div role="status"></div></section>';
  }
  const choices = new Map();
  function flex(day) {
    const rows = combinations(poolFor(day));
    if (!rows.length) return '';
    const row = rows.find(r => r.picks.length === choices.get(dayKey(day))) || rows[0], n = row.picks.length;
    return '<section class="nb-flex" data-day="' + day + '" data-group="' + esc(row.id) + '">' +
      '<div class="nb-flex-head"><h4>Flex candidates</h4><div>' + rows.map(r => '<button type="button" aria-label="' +
        r.picks.length + ' picks" data-nb-size="' + r.picks.length + '" aria-pressed="' + (r===row) + '">' + r.picks.length + '</button>').join('') +
      '</div></div><p class="sp-note">One per game. Each line clears 54% at the lowest book estimate.</p>' +
      row.picks.map(p=>line(p,'')).join('') +
      '<details><summary>Check ' + n + '-pick Flex payout</summary><p class="sp-note">Enter the total multipliers shown for this exact entry, including stake. Leave unpaid tiers blank.</p>' +
      '<div class="nb-tiers">' + [n,n-1,n-2].map(k => '<label>' + k + '/' + n + ' hits<input type="number" inputmode="decimal" step="any" min="0" max="100000" placeholder="×" data-nb-tier="' + k + '"><small>' + pct(row.dist[k]) + ' chance</small></label>').join('') +
      '</div><p class="sp-note">Experimental. Assumes independent games and treats pushes as misses.</p><button class="sp-btn" type="button" data-nb-check>Check return</button>' +
      '<button class="sp-btn" hidden type="button" data-nb-transfer>Open in Pick Builder</button><div role="status"></div></details></section>';
  }
  function bind(root) {
    const notes = (panel,text) => { panel.querySelector('[role=status]').textContent = text; };
    root.addEventListener('input',e=>{
      if (!e.target.matches('[data-nb-tier]')) return;
      const section=e.target.closest('.nb-flex');
      section.querySelector('[data-nb-transfer]').hidden=true;
      notes(section,'');
    });
    root.addEventListener('click',e=>{
      const action=e.target.closest('[data-nb-size],[data-nb-check],[data-nb-transfer],[data-nb-extra]');
      if (!action) return;
      const panel=action.closest('.nb-flex,.nb-offers');
      const day=action.dataset.day || panel.dataset.day;
      const pool=poolFor(day);
      if (action.hasAttribute('data-nb-extra')) {
        const pick=pool.find(p=>p.offer_id===action.dataset.nbExtra);
        notes(panel,pick ? add([pick]) || 'Added to Pick Builder.' : 'Line expired. Refresh the board.');
        return;
      }
      if (action.hasAttribute('data-nb-size')) {
        choices.set(dayKey(day),Number(action.dataset.nbSize));
        panel.outerHTML=flex(day) || '<p class="sp-note">Lines expired. Refresh the board.</p>';
        return;
      }
      const row=combinations(pool).find(r=>r.id===panel.dataset.group);
      panel.querySelector('[data-nb-transfer]').hidden=true;
      if (!row) return notes(panel,'These lines changed or expired. Refresh before checking.');
      const payouts={};
      for (const input of panel.querySelectorAll('[data-nb-tier]')) {
        if (!input.validity.valid) return notes(panel,'Check the payout multipliers.');
        if (input.value) payouts[input.dataset.nbTier]=Number(input.value);
      }
      const result=evaluate(row,payouts);
      if (!result) return notes(panel,'Enter decreasing payouts for all hits and one miss. The top multiplier must exceed 1×.');
      const text='Estimated net return ' + (result.net>0?'+':'') + pct(result.net) + '. ';
      if (!result.positive) return notes(panel,text+'Pass at this payout.');
      if (action.hasAttribute('data-nb-transfer')) return notes(panel,add(row.picks,payouts,row.expires) || 'Added to Pick Builder.');
      notes(panel,text+'Positive at the entered payout.');
      panel.querySelector('[data-nb-transfer]').hidden=false;
    });
  }
  return { rank,extras,combinations,evaluate,more,flex,bind,poolFor };
}
