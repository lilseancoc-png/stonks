// TEMPORARY, on this branch only, never merged: one read-only stock quote
// call to Webull's paper host with the Actions secrets, and a fixed label for
// why it was refused. No store, no site call, no order. Prints no key, no
// ticker and no text from Webull.
import { createWebullClient } from "../lib/webull-client.mjs";
import { localKeys } from "../lib/webull-data/local.mjs";
import { STOCK_SNAPSHOT_PATH } from "../lib/webull-data/options.mjs";

const label = (err) => {
  const s = `${err?.code || ""} ${err?.message || ""}`;
  if (/x-signature/i.test(s) || /signature/i.test(s)) return "signature refused (key known, secret does not match)";
  if (/access-token|token/i.test(s)) return "access token missing or invalid";
  if (/timestamp/i.test(s)) return "timestamp refused";
  if (/invalid credentials|verify your credentials|correct environment|app.?key/i.test(s)) return "app key not known to the paper environment";
  if (/permission|subscri|entitle/i.test(s)) return "no permission for this data";
  if (err?.code === "NETWORK") return "no answer";
  return "other reason";
};
const keys = localKeys();
if (!keys) { console.log("Key check: a key or secret is blank."); process.exit(1); }
const yn = (b) => (b ? "yes" : "no");
const read = { "app key": process.env.WEBULL_APP_KEY, "app secret": process.env.WEBULL_APP_SECRET };
const parts = {};
for (const [name, v] of Object.entries(read)) {
  const t = String(v).trim();
  parts[name] = t.match(/[A-Za-z0-9_\-+/]{20,}/g) || [];
  console.log(`Key check, ${name}: space inside ${yn(/[ \t]/.test(t))}, more than one line ${yn(/[\r\n]/.test(t))}, quote ${yn(/["'`]/.test(t))}, colon ${yn(/:/.test(t))}, equals sign ${yn(/=/.test(t))}, has a name like APP_KEY in it ${yn(/app.?(key|secret)|webull|token/i.test(t))}, long values found ${parts[name].length}.`);
}
const attempt = async (name, pair) => {
  try {
    await createWebullClient({ ...pair, timeoutMs: 10000 }).get(STOCK_SNAPSHOT_PATH, { category: "US_STOCK", symbols: "AAPL" });
    console.log(`Key check, ${name}: Webull accepted the keys.`);
    return true;
  } catch (err) {
    console.log(`Key check, ${name}: refused, status ${Number(err?.status) || "none"}: ${label(err)}.`);
    return false;
  }
};
// The name typed in front of each value, as one of a fixed list, and whether
// anything is left over once the name, "=" and the value are taken away.
const pick = (v) => {
  const t = String(v).trim(), eq = t.indexOf("=");
  const name = eq > 0 ? t.slice(0, eq).trim().toUpperCase() : "", rest = (eq > 0 ? t.slice(eq + 1) : t).trim();
  const which = /SECRET/.test(name) ? "a secret" : /API.?KEY/.test(name) ? "an API key" : /APP.?KEY/.test(name) ? "an app key" : /TOKEN/.test(name) ? "a token" : name ? "another name" : "no name";
  return { which, live: /LIVE|PROD|REAL/.test(name), paper: /PAPER|SANDBOX|TEST/.test(name), rest, plain: /^[A-Za-z0-9]+$/.test(rest) };
};
const a = pick(read["app key"]), b = pick(read["app secret"]);
for (const [n, x] of [["app key", a], ["app secret", b]]) console.log(`Key check, ${n} box: holds ${x.which}; name says real account ${yn(x.live)}, paper ${yn(x.paper)}; value is letters and digits only ${yn(x.plain)}, empty ${yn(!x.rest)}.`);
console.log(`Key check: same value after the names ${yn(a.rest === b.rest)}.`);
let ok = a.rest && b.rest ? await attempt("names left out", { appKey: a.rest, appSecret: b.rest }) : false;
if (!ok && a.which === "a secret" && b.which !== "a secret") ok = await attempt("names left out and boxes swapped", { appKey: b.rest, appSecret: a.rest });
if (!ok) process.exitCode = 1;
