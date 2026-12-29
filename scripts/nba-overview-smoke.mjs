// Fixture-only coverage for the NBA overview and its private archive join.
import './nba-plays-smoke.mjs';
import assert from 'node:assert/strict';
import { nbaWorkspace } from '../sports/nba.mjs';
import { buildPlayerLog } from '../lib/sports/read.mjs';
import { packRows } from '../lib/sports/rows.mjs';

const rows = [24, 28, 25, null, 27].map((points, i) => ({
  sport:'nba', player_id:'1966', team:'lal', opponent:i % 2 ? 'phx' : 'gs', home:!!(i%2),
  season:2026, season_type:'REG', game_id:'g'+i, date:'2026-12-1'+(8-i), position:'F',
  minutes:points != null ? 30 : null, played:points != null, stats:{points, rebounds:6}
}));
const load = async kind => {
  if (kind === 'players') return { players:[{ player_id:'1966', name:'Example Player', position:'F', team:'lal' }] };
  if (kind === 'player-games') return packRows(rows);
  if (kind === 'lines') return { lines:{
    'g0|1966|points':[24.5,'',23.5,''], 'g1|1966|points':[26.5,'',28.5,''],
    'g2|1966|points':[25,'',25,''], 'g4|1000|points':[7,'',7,'']
  }};
  return null;
};
const player = await buildPlayerLog({load,sport:'nba',playerId:'1966',seasons:[2026],includeChartLines:true});
const l = {}, nba = nbaWorkspace({ league:()=>l, escape:String, label:String, time:String, season:String });
nba.start('1966');
l.player = player;
const c = l.nba;
const view = () => nba.data(player,c,l.lh);
assert.deepEqual(view().rows.map(x=>[x.opening,x.original,x.outcome]),
  [[24.5,23.5,'hit'],[26.5,28.5,'miss'],[25,25,'push'],[undefined,null,'na']]);
assert.equal(view().rate,50);
assert.equal(view().graded,2);
assert.equal(view().mean,26);
assert.match(nba.overview(),/Previous lines/);
assert.match(nba.photo(player.player),/espncdn\.com\/i\/headshots\/nba\/players\/full\/1966\.png/);
assert.match(nba.photo({player_id:'nbacom:2544',name:'Example Player'}),/cdn\.nba\.com\/headshots\/nba\/latest\/260x190\/2544\.png/);
assert.doesNotMatch(nba.photo({player_id:'../other',name:'Example Player'}),/<img/);

player.next_game = { game_id:'next' };
player.upcoming = [{game_id:'next',opponent:'gs'}];
const series = {game_id:'next',player_id:'1966',stat:'points',summary:{prizepicks:{latest:26.5}}};
l.lh = { data:{ series:[{...series,game_id:'past',summary:{prizepicks:{latest:99}}},series] } };
assert.equal(view().line,26.5);
assert.equal(view().graded,4);
assert.equal(view().rows[0].original,23.5);
c.range='h2h';
assert.equal(view().rows.length,3);
c.venue='away'; c.custom=25; c.side='under';
assert.equal(view().rate,50);
assert.equal(view().pushes,1);
c.custom=null;
series.summary.prizepicks = {latest:null,pulled:true,last_line:26.5};
assert.equal(view().fixed,false);
assert.equal(view().line,null);
nba.start('1966',{dataset:{nbStat:'rebounds',nbSide:'under',nbQuote:'6.5'}});
assert.equal(nba.data(player,l.nba,l.lh).rate,100);
console.log('NBA overview archive, DNP, push, player ID, matchup, quote and comparison checks passed.');
