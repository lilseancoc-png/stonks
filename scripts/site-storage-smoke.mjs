import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BUCKETS, requireSportsStorage, siteSettingsBytes } from '../lib/site-storage.mjs';
import { exchangeOwnerCode, refreshOwnerCheck } from '../lib/mcp/oauth.mjs';
import { verifyDiscord } from '../lib/discord-verifier.mjs';

const id = '41';
const secret = () => randomBytes(32).toString('hex');
const delegateKey = secret();
const source = {
  SESSION_SECRET:secret(), DISCORD_CLIENT_ID:'app', DISCORD_CLIENT_SECRET:secret(),
  DISCORD_GUILD_ID:'21', DISCORD_TOPPICKS_ROLE_ID:'33', PRIVATE_DATA_ENABLED:'1',
  DISCORD_DELEGATE_KEY:delegateKey, DISCORD_DELEGATE_REDIRECT_URI:'https://example.com/api/auth/discord-callback',
};
const client = {
  SESSION_SECRET:secret(), DISCORD_CLIENT_ID:'app', DISCORD_DELEGATE_KEY:delegateKey,
  DISCORD_REDIRECT_URI:source.DISCORD_DELEGATE_REDIRECT_URI, DISCORD_VERIFIER_ORIGIN:'https://mingstreet.app',
};
let role = true, calls = 0;
const access = secret(), refresh = secret();
async function discord(url, init) {
  calls++;
  if (url.endsWith('/token')) {
    const params = new URLSearchParams(init.body);
    assert.equal(params.get('redirect_uri'),source.DISCORD_DELEGATE_REDIRECT_URI);
    return Response.json({access_token:access, refresh_token:refresh, expires_in:604800});
  }
  assert.ok(url.endsWith('/21/member'));
  assert.equal(init.headers.Authorization, 'Bearer '+access);
  return Response.json({roles:role?['33']:[],user:{id,username:'Owner'}});
}
async function relay(url, init) {
  assert.equal(url, 'https://mingstreet.app/api/auth/discord-verify');
  assert.equal(init.redirect,'error');
  let response;
  const res = {
    setHeader(k,v) { assert.equal(v,'private, no-store'); },
    status(n) { this.statusCode=n; return this; },
    json(data) {
      for (const value of [source.SESSION_SECRET, source.DISCORD_CLIENT_SECRET, access, refresh])
        assert(!JSON.stringify(data).includes(value));
      response = Response.json(data,{status:this.statusCode});
    },
  };
  await verifyDiscord({...init,body:JSON.parse(init.body)},res,source,discord);
  return response;
}
const attempt = async env => exchangeOwnerCode('test', 'https://ignored.invalid/', env, relay);
assert(!(await attempt({...client,DISCORD_DELEGATE_KEY:secret()})).check?.ok);
assert.equal(calls,0);
const first = await attempt(client);
assert.equal(first.check.user.id,id);
assert.equal((await refreshOwnerCheck(first.discord,client,relay)).check.user.id,id);
assert(!(await refreshOwnerCheck({dr:'invalid'},client,relay)).check?.ok);
role=false;
assert(!(await refreshOwnerCheck(first.discord,client,relay)).check.ok);
assert(!(await attempt(client)).check.ok);

const settings=JSON.stringify({ version:1, values:{ SPORTS_ENABLED:false, PICKS_COUNT:5 },
  history:[{changes:[{key:'SPORTS_ENABLED'},{key:'PICKS_COUNT'}]}] });
for(const [site,key] of [['sports','SPORTS_ENABLED'],['stocks','PICKS_COUNT']]){
  const doc=JSON.parse(siteSettingsBytes(settings,site));
  assert.deepEqual(Object.keys(doc.values),[key]);
  assert.deepEqual(doc.history[0].changes,[{key}]);
}
const env={ R2_ACCOUNT_ID:'test',R2_BUCKET:BUCKETS.sports,R2_ACCESS_KEY_ID:'a',R2_SECRET_ACCESS_KEY:'b' };
const store={backend:'r2', rawGet:async()=>Buffer.from('{"v":1,"objects":42,"verified":43}')};
await requireSportsStorage(store,env);
await assert.rejects(requireSportsStorage({...store,rawGet:async()=>null},env));
await assert.rejects(requireSportsStorage(store,{...env,R2_BUCKET:BUCKETS.stocks}));
for (const name of ['sports-data','sports-props','nba-prop-research']) {
  const yaml=readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
  assert(!yaml.includes('secrets.R2_'));
  for(const k of Object.keys(env)) assert(yaml.includes('secrets.SPORTS_'+k));
}
console.log('Verified delegated login, role revocation, separate settings, bucket guards and worker secrets.');
