// Dispatch only opaque tickets. Inputs and results stay in the Sports bucket.
// The workflow can never choose an arbitrary command, principal, ref or URL.
import { createHash, randomUUID } from 'node:crypto';
import { currentTier } from '../cpu-budget.mjs';
import { BUCKETS } from '../site-storage.mjs';

export const JOB_PREFIX = '_stonks/sports-refresh/v1/';
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const MAX_WAIT = 4 * 60000, RESULT_LIFE = 90000;
export const HEAVY_TOOLS = new Set(['sports_get_board', 'sports_safe_overs', 'sports_game_day', 'sports_build_entry', 'sports_best_bets']);
const fail = (status, message) => { throw Object.assign(new Error(message), { status, expose:true }); };
const jobKey = id => JOB_PREFIX + id + '.json';
const read = async (store, key) => JSON.parse(await store.rawGet(key) || 'null');
const write = (store, key, value) => store.rawPut(key, Buffer.from(JSON.stringify(value)));
const fingerprint = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
// Production never silently resumes heavy CPU work on a missing credential.
export const useWorker = env => env.VERCEL_ENV === 'production' && env.R2_BUCKET === BUCKETS.sports;
export const canDispatch = env => useWorker(env) && !!env.SPORTS_DISPATCH_TOKEN;

async function dispatch(id, env) {
  const url = 'https://api.github.com/repos/lilseancoc-png/stonks/actions/workflows/sports-refresh.yml/dispatches';
  const r = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + env.SPORTS_DISPATCH_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type':'application/json' },
    body: JSON.stringify({ ref:'main', inputs:{ ticket:id } }),
  });
  if (!r.ok) throw Object.assign(Error('Refresh dispatch failed'), { rejected:r.status >= 400 && r.status < 500 });
}

// Collapse duplicate clicks across warm instances. A completed job is never
// reused by a NEW refresh. Results can only be requested by ticket and owner.
export async function requestJob(store, owner, input, env, { clock = Date.now, send = dispatch } = {}) {
  if (!canDispatch(env) || !/^[a-f0-9]{12}$/.test(owner)) fail(503, 'Refresh worker is unavailable.');
  if (Buffer.byteLength(JSON.stringify(input)) > 16384) fail(413, 'Refresh request too large.');
  const key = JOB_PREFIX + 'active-' + owner + '.json', hash = fingerprint(input);
  const reserveSlot = () => store.withLease('refresh-' + owner, async guard => {
    const now = clock();
    const recent = (await read(store, key) || []).filter(q => now - q.at < MAX_WAIT);
    const last = recent.find(q => q.hash === hash);
    if (last) {
      const record = await read(store, jobKey(last.id));
      if (record?.state === 'waiting' || record?.state === 'running') return { id:last.id };
    }
    if (recent.filter(q => now - q.at < 60000).length >= 12) fail(429, 'Too many simultaneous refreshes. Try again shortly.');
    const id = randomUUID();
    guard();
    await write(store, jobKey(id), { v:1, state:'waiting', owner, input, created:now });
    await write(store, key, [{id, at:now, hash}, ...recent]);
    return {id, start:true};
  });
  let reserve = await reserveSlot();
  // Another instance may still be writing the duplicate's ticket.
  for (const delay of [150, 350, 750, 1200]) {
    if (!reserve.busy) break;
    await new Promise(resolve => setTimeout(resolve, delay));
    reserve = await reserveSlot();
  }
  if (reserve.busy) fail(409, 'Another refresh is starting. Please retry.');
  const { id, start } = reserve.result;
  if (start) {
    try { await send(id, env); }
    catch (err) {
      if (err.rejected) {
        const message = 'Refresh worker rejected the request. Check its GitHub permission.';
        await write(store, jobKey(id), { v:1, owner, input:{op:input.op}, state:'error', status:503, message });
        fail(503, message);
      }
      // An ambiguous network failure could still have started the job.
      // Don't retry a mutation locally or replay it on another runner.
      fail(503, 'Could not confirm the background refresh. Check again shortly.');
    }
  }
  return id;
}

export async function jobResult(store, owner, id, channel, clock = Date.now) {
  if (typeof id !== 'string' || !UUID.test(id)) fail(400, 'Invalid refresh ticket.');
  const row = await read(store, jobKey(id));
  if (row?.v !== 1 || row.owner !== owner || row.input?.op !== channel) fail(404, 'Refresh not found.');
  const now = clock();
  if (row.state === 'error') fail(row.status, row.message);
  if (row.state !== 'done') {
    if (now - row.created >= MAX_WAIT) fail(504, 'Refresh took too long. Request current data again.');
    return null;
  }
  if (!Number.isFinite(row.until) || now >= row.until) fail(409, 'The refresh expired. Request current data again.');
  return row.result;
}

// Called only by the worker. Claiming under a short lease prevents a rerun
// from processing an already-started job, including a payout confirmation.
export async function runJob(store, id, execute, clock = Date.now) {
  if (!UUID.test(id)) throw Error('Invalid ticket');
  const claim = await store.withLease('refresh-claim-' + id.slice(0,2), async guard => {
    const row = await read(store, jobKey(id));
    if (row?.v !== 1 || row.state !== 'waiting' || !/^[a-f0-9]{12}$/.test(row.owner) ||
        !(row.created <= clock() && clock() - row.created < MAX_WAIT)) return null;
    row.state = 'running';
    guard();
    await write(store, jobKey(id), row);
    return row;
  });
  if (claim.busy) throw Error('Refresh claim busy');
  if (!claim.result) return false;
  const { owner, input, created } = claim.result;
  const receipt = { v:1, owner, input:{op:input.op}, created };
  const start = clock();
  try {
    const result = await execute(input, owner);
    const end = clock();
    // Never retimestamp provider data. Respect shorter original expirations.
    const until = Math.min(end + RESULT_LIFE, created + MAX_WAIT, start + 5 * 60000,
      ...[result?.expires_utc, result?.board?.expires_utc, result?.quote?.expires_utc].map(Date.parse).filter(Number.isFinite));
    await write(store, jobKey(id), { ...receipt, state:'done', until, result });
    return true;
  } catch (err) {
    const safe = err?.expose && [400,403,404,409,422,429].includes(err.status);
    await write(store, jobKey(id), { ...receipt, state:'error', status:safe ? err.status : 502,
      message:safe ? String(err.message).slice(0,240) : 'Could not refresh current data. Please retry.' });
    if (!safe) throw Error('Background refresh failed');
    return true;
  }
}

export async function cleanJobs(store, now) {
  for (const o of await store.rawList(JOB_PREFIX)) {
    if (o.key.startsWith(JOB_PREFIX) && UUID.test(o.key.slice(JOB_PREFIX.length, -5)) &&
        o.key.endsWith('.json') && now - Date.parse(o.uploadedAt) > 3600000) await store.rawDel(o.key);
  }
}

export async function pageJob(store, owner, input, env, res) {
  const id = await requestJob(store, owner, input, env);
  const tier = await currentTier(store);
  return res.status(202).json({schema_version:1, ticket:id, retry_ms:tier >= 90 ? 6000 : 3500});
}

// Work can outlast the client's connection. Poll the SAME request on retry,
// without fetching fresh lines twice or presenting a prior result as fresh.
export async function mcpRefresh(store, sub, name, parameters, env, ToolError) {
  const { refresh_id, ...args } = parameters;
  const owner = fingerprint(['sports-mcp', sub]).slice(0,12);
  const op = name + ':' + fingerprint(Object.entries(args).sort(([a],[b]) => a.localeCompare(b)));
  try {
    const id = refresh_id || await requestJob(store, owner, { op, name, args }, env);
    const end = Date.now() + (refresh_id ? 12000 : 27000);
    do {
      const result = await jobResult(store, owner, id, op);
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 3000));
    } while (Date.now() < end);
    return { schema_version:'1.0', access:'owner', tool:name, as_of:null, ai_calls:0,
      results:{ state:'refresh_pending', refresh_id:id },
      warnings:['No current result yet. Repeat the same tool and arguments with refresh_id ' + id + ' to retrieve it.'] };
  } catch (err) {
    throw new ToolError('UNAVAILABLE', err.expose ? err.message : 'Sports refresh is temporarily unavailable.');
  }
}
