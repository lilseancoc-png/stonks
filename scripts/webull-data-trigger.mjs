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
const raw = [process.env.WEBULL_APP_KEY, process.env.WEBULL_APP_SECRET];
console.log(`Key check: same value in both ${keys.appKey === keys.appSecret ? "yes" : "no"}; space, quote, colon or equals sign inside ${raw.some((v) => /[\s"':=]/.test(String(v).trim())) ? "yes" : "no"}.`);
try {
  await createWebullClient({ ...keys, timeoutMs: 10000 }).get(STOCK_SNAPSHOT_PATH, { category: "US_STOCK", symbols: "AAPL" });
  console.log("Key check: Webull accepted the keys.");
} catch (err) {
  console.log(`Key check: refused, status ${Number(err?.status) || "none"}: ${label(err)}.`);
  process.exitCode = 1;
}
