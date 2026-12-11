// The pick'em app list and its switch (2026-12-11), kept in a module with no
// imports: book-grid.mjs, outlier-book.mjs and prop-sources.mjs build sets
// from it at load, and pickem-apps.mjs sits on an import cycle
// (nba-market -> read -> sleeper -> prop-sources -> book-grid). See
// pickem-apps.mjs for what each app's price means.
export const PICKEM_APPS = Object.freeze(['sleeper', 'dabble', 'parlayplay', 'pick6']);
// Sports PropLine lists these apps for and we read player prices in.
export const PICKEM_APP_SPORTS = Object.freeze(['nba', 'nfl', 'mlb']);
export const APP_NAMES = Object.freeze({ sleeper: 'Sleeper', dabble: 'Dabble', parlayplay: 'ParlayPlay', pick6: 'DraftKings Pick6' });
export const PK_FIELDS = Object.freeze(['time_utc', 'line (null = pulled from the app)', 'over_american (Sleeper: the multiplier as American odds)', 'under_american', 'alt rungs [[line, over_american, payout multiplier]]', 'exact (1 = the provider’s change time)']);
export const pickemAppsOn = (env = process.env) => String(env?.SPORTS_PICKEM_APPS ?? '').trim() !== '0';
// The apps read for a sport (empty when switched off or not listed there).
export const pickemAppsFor = (sport, env = process.env) => (pickemAppsOn(env) && PICKEM_APP_SPORTS.includes(sport) ? PICKEM_APPS.slice() : []);
export const isPickemApp = (book) => PICKEM_APPS.includes(book);
