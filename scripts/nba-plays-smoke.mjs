import assert from 'node:assert/strict';
import { nbaPlays } from '../sports/nba-plays.mjs';
import { oddsCalcFactory } from '../lib/sports/odds-calc.mjs';
const engine = nbaPlays({hitDistribution:oddsCalcFactory().hitDistribution});
const now = Date.parse('2026-12-01T18:00Z');
const games = Array.from({length:7}, (_,i) => ({
  game_id:'g'+i, home_team:'t'+i, away_team:'a'+i, day:'today',
  status:'scheduled', start_utc:new Date(now+3600000).toISOString()
}));
const offers = games.map((g,i) => ({
  offer_id:'q'+i, game_id:g.game_id, start_utc:g.start_utc, player_id:'p'+i, team:g.home_team,
  stat:'points', threshold:18.5, side:'over', risk:false, offer_type:'standard',
  low:.6, expires_utc:new Date(now+10000).toISOString()
}));
const a = offers[0];
const more = [1,2,3].map(i=>({...a,offer_id:'extra'+i,player_id:'extra'+i,low:.52}));
const props = { sources:{lineups:{},lines:{state:'ok'}}, slates:[
  {day:'today',offers:[...offers,...more,...[{low:.5},{risk:true},{offer_type:'goblin'},{expires_utc:null},{offer_type:'demon'}].map((x,i)=>({...a,...x,player_id:'bad'+i})),{...a,low:.59}]},
  {day:'opportunity_today',offers:[a,{...a,stat:'assists'}]}
]};
const pool=engine.rank(props,games,'today',false,now);
assert.equal(pool.length,10);
assert.deepEqual(engine.extras(pool,'g0',[a]),more);
assert.equal(engine.rank(props,games,'today',true,now)[0].stat,'assists');
assert.equal(engine.rank(props,games,'tomorrow',false,now).length,0);
assert.equal(engine.rank(props,games,'today',false,now+10000).length,0);
assert.equal(engine.rank({...props,saved:{old:true}},games,'today',false,now).length,0);
assert.equal(engine.rank(props,[{...games[0],status:'final'}],'today',false,now).length,0);
const rows=engine.combinations(pool);
assert.deepEqual(rows.map(r=>r.picks.length),[3,4,5,6]);
assert.equal(engine.combinations([a,offers[1],{...offers[2],player_id:a.player_id}]).length,0);
assert.equal(engine.combinations([a,offers[1],{...offers[2],low:.53}]).length,0);
assert.equal(engine.combinations([a,offers[1],{...a,player_id:'different'}]).length,0);
for (const row of rows) {
  assert.equal(new Set(row.picks.map(p=>p.game_id)).size,row.picks.length);
  assert.ok(Math.abs(row.dist.reduce((sum,p)=>sum+p,0)-1)<1e-10);
}
assert.equal(engine.evaluate(rows[0],{}),null);
assert.equal(engine.evaluate(rows[0],{3:3,2:4}),null);
assert.equal(engine.evaluate(rows[0],{3:1.5,2:.5}).positive,false);
const result=engine.evaluate(rows[0],{3:4,2:1});
assert.ok(result.positive && Math.abs(result.net - .296)<1e-10);
console.log('NBA extra lines, Flex combinations and payout checks passed.');
