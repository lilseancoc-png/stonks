#!/usr/bin/env node
// The list of Webull paper trades to handle by hand while the site is down
// (lib/outage-list.mjs, docs/site-down.md). Reads three saved files from the
// private store; sends nothing and writes nothing.
//
// Privately, on the Mac (full list, with names):
//   cd ~/MingStreet-Webull/data-archive/stonks && git pull --ff-only
//   node --env-file=$HOME/.mingstreet/r2-read.env scripts/outage-list.mjs
// On GitHub (public log) it prints counts only, whatever the options.
import { createStore, withPublishedGenerations } from "../lib/datastore.mjs";
import { folderStore } from "../lib/store-restore.mjs";
import { outageList, outageCountsText, outageFullText } from "../lib/outage-list.mjs";

const countsOnly = !!process.env.GITHUB_ACTIONS || process.argv.includes("--counts");
const folder = process.argv.find((a) => a.startsWith("--from-folder="))?.slice(14);
try {
  const store = folder ? withPublishedGenerations(folderStore(folder)) : createStore();
  if (!folder && !store.hasToken?.()) throw new Error("no store key");
  const read = async (key) => {
    const body = await store.get(key);
    if (body == null) return null;
    try { return JSON.parse(Buffer.from(body).toString("utf8")); } catch { return null; }
  };
  const [ledger, acc, engines] = await Promise.all([read("webull-paper-ledger.json"), read("picks-accuracy.json"), read("engines-record.json")]);
  const r = outageList({ ledger, acc, engines });
  for (const line of countsOnly ? outageCountsText(r) : outageFullText(r)) console.log(line);
  if (!r.ledgerRead) process.exitCode = 1;
} catch (err) {
  // The error text can name the bucket or a key, so the public log gets its
  // kind only.
  console.log(`Outage list: could not read the store${countsOnly ? "" : ` (${String(err?.message || err).split("\n")[0]})`}.`);
  process.exitCode = 1;
}
