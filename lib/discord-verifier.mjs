// The owner of the Discord application keeps its secret, guild and role IDs.
// A second first-party origin can exchange only codes for its registered URI.
// Neither service needs the other's session key, data store or browser cookie.
import { timingSafeEqual } from 'node:crypto';
import { tokens } from './mcp/tokens.mjs';

export function delegated(env) {
  return env.DISCORD_VERIFIER_ORIGIN === 'https://mingstreet.app' &&
    env.DISCORD_DELEGATE_KEY?.length >= 32 && !!env.DISCORD_REDIRECT_URI;
}

export async function verifyRemotely(env, body, fetchImpl = fetch) {
  if (!delegated(env)) throw Error('Discord verifier not configured');
  const r = await fetchImpl(env.DISCORD_VERIFIER_ORIGIN + '/api/auth/discord-verify', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(18000),
    headers: { authorization: 'Bearer ' + env.DISCORD_DELEGATE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (r.status === 403) return { check: { ok: false, reason: 'role' } };
  if (!r.ok) return { temporary: true };
  const { user, grant } = await r.json();
  if (!user?.id || !user.name || typeof grant !== 'string' || !grant) return { temporary: true };
  return { check: { ok: true, user }, discord: { dr: grant }, via: 'delegated' };
}

export async function verifyDiscord(req, res, env = process.env, fetchImpl = fetch) {
  res.setHeader('Cache-Control', 'private, no-store');
  const key = env.DISCORD_DELEGATE_KEY;
  const uri = env.DISCORD_DELEGATE_REDIRECT_URI;
  const header = Buffer.from(req.headers?.authorization || '');
  const expected = Buffer.from('Bearer ' + key);
  if (env.PRIVATE_DATA_ENABLED !== '1' || !key || key.length < 32 || !uri ||
      req.method !== 'POST' || header.length !== expected.length || !timingSafeEqual(header, expected)) {
    return res.status(404).json({ error: 'not found' });
  }
  const deny = () => res.status(403).json({ error: 'denied' });
  const retry = () => res.status(503).json({ error: 'verification unavailable' });
  const { code, grant } = req.body || {};
  try {
    const oauth = await import('./mcp/oauth.mjs');
    if (!oauth.ownerAuthConfigured(env) || env.DISCORD_VERIFIER_ORIGIN) return retry();
    let result;
    if (typeof code === 'string' && code && code.length <= 1024 && !grant) {
      result = await oauth.exchangeOwnerCode(code, uri, env, fetchImpl);
    } else if (typeof grant === 'string' && !code) {
      const rt = await tokens.openDelegate(env, uri, grant);
      if (!rt?.sub) return deny();
      result = await oauth.refreshOwnerCheck(rt, env, fetchImpl);
      if (!result.temporary && result.check?.user?.id !== rt.sub) return deny();
    } else return deny();
    if (result.temporary || result.check?.temporary) return retry();
    if (!result.check?.ok) return deny();
    const user = result.check.user;
    // A purpose-specific encrypted grant can only be redeemed here. Raw
    // Discord tokens stay on this side of the server-to-server exchange.
    const next = await tokens.sealDelegate(env, uri, { sub: user.id, ...result.discord });
    return res.status(200).json({ user, grant: next });
  } catch { return retry(); }
}
