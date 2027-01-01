// A new process per ticket. Only a validated private record selects the work.
// Never include the payload, ticket, URLs or provider errors in public logs.
import { pathToFileURL } from 'node:url';
import { requireSportsStorage } from '../lib/site-storage.mjs';
import { HEAVY_TOOLS, runJob } from '../lib/sports/refresh-jobs.mjs';
import { OWNER_SETTINGS_KEY, runtimeEnvOverrides } from '../lib/owner-settings.mjs';

export async function executeRefresh(input, owner, store, env = process.env) {
  if (env.SPORTS_ENABLED === '0') throw Error('Sports disabled');
  if (input.op === 'page') {
    const {performPageRefresh} = await import('../lib/sports/http.mjs');
    return performPageRefresh(input, owner, store, env);
  }
  // Only these read-only tools. No session impersonation or HTTP dispatch.
  if (!HEAVY_TOOLS.has(input.name) || !input.op.startsWith(input.name + ':')) throw Error('Unknown job');
  const {toolsFor, validateArgs, ToolError} = await import('../lib/mcp/tools.mjs');
  const {sportsReadOnlyStore} = await import('../lib/mcp/read-only-store.mjs');
  const principal = { owner:true };
  const tool = toolsFor(principal, env, 'sports').find(t => t.name === input.name);
  if (!tool?.sports) throw Error('Unavailable tool');
  try {
    const args = validateArgs(tool.inputSchema, input.args);
    const ctx = {principal, sportsStore:sportsReadOnlyStore(store), env,
      origin:'https://mingstreet-sports.vercel.app', now:Date.now};
    return await tool.run(ctx, args);
  } catch (e) {
    if (e instanceof ToolError) throw Object.assign(e, {expose:true, status:400});
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {store} = await import('../lib/datastore.mjs');
    await requireSportsStorage(store);
    if (!process.env.PROPLINE_API_KEY) throw Error('Missing provider');
    const overrides = runtimeEnvOverrides(await store.get(OWNER_SETTINGS_KEY));
    for (const [key, value] of Object.entries(overrides || {})) {
      if (key.startsWith('SPORTS_')) process.env[key] = value;
    }
    const ran = await runJob(store, process.env.SPORTS_TICKET,
      (input, owner) => executeRefresh(input, owner, store));
    console.log(ran ? 'Processed one Sports request.' : 'No active request for this ticket.');
  } catch {
    console.error('Sports refresh unavailable. Check the worker, storage and feed status.');
    process.exitCode = 1;
  }
}
