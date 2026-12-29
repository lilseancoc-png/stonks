// The Sports deployment requires its own signed Owner session with both
// compatibility claims and a subject. SPORTS_ENABLED=0 is the kill switch.
// PRIVATE_DATA_ENABLED=1 is required because every Sports record lives in the
// private store.
export function sportsEnabled(session, env = process.env) {
  return env.PRIVATE_DATA_ENABLED === '1' && env.SPORTS_ENABLED !== '0' && isSportsOwner(session);
}

export function isSportsOwner(session) {
  return session?.tr === true && session?.tp === true &&
    typeof session.sub === 'string' && session.sub.trim().length > 0;
}

// 404 when the feature is switched off (it does not exist for anyone), 403
// when it is on but this visitor is not a signed Owner.
export function sportsDeniedStatus(env = process.env) {
  return env.PRIVATE_DATA_ENABLED === '1' && env.SPORTS_ENABLED !== '0' ? 403 : 404;
}
