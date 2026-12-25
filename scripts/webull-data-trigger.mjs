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
let ok = await attempt("as saved", { appKey: keys.appKey, appSecret: keys.appSecret });
// The same two values with only the extra characters around them left out.
const k = parts["app key"].filter((x) => !/webull|app_/i.test(x)), s2 = parts["app secret"].filter((x) => !/webull|app_/i.test(x));
const clean = k.length && s2.length ? { appKey: k[0], appSecret: s2[s2.length - 1] } : null;
if (!ok && clean && (clean.appKey !== keys.appKey || clean.appSecret !== keys.appSecret)) ok = await attempt("extra characters left out", clean);
if (!ok) process.exitCode = 1;
