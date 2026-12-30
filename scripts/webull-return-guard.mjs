#!/usr/bin/env node
// Should the Webull jobs wait for a new deploy? (lib/site-return.mjs,
// docs/site-down.md). Two steps, so a normal run costs one page read:
//   page    is the site serving a page a day or more older than this
//           checkout? Writes stale=1 to $GITHUB_OUTPUT.
//   ledger  only after stale=1 (needs npm ci and the R2_* secrets): has the
//           mirror missed a whole trading day? Writes hold=1.
// Never fails and never blocks on an error: a page or a store it cannot read
// means no wait. WEBULL_RETURN_GUARD=off skips both. Prints fixed words and
// ages only (public log).
import { appendFileSync, readFileSync } from "node:fs";
import { mirrorUrl, pageBuiltAt, pageIsStale, missedSessions } from "../lib/site-return.mjs";

const out = (line) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`); };
const off = /^(off|0|false|no)$/i.test(String(process.env.WEBULL_RETURN_GUARD || "").trim());
const step = process.argv[2];
try {
  if (off) console.log("Return check: turned off.");
  else if (step === "page") {
    const res = await fetch(new URL("/", mirrorUrl(process.env.WEBULL_MIRROR_URL)), { signal: AbortSignal.timeout(20000) });
    const served = res.status === 200 ? pageBuiltAt(await res.text()) : null;
    const repo = pageBuiltAt(readFileSync(process.env.RETURN_GUARD_PAGE || new URL("../index.html", import.meta.url), "utf8"));
    if (pageIsStale(served, repo)) {
      console.log(`Return check: the site serves a page ${Math.floor((repo - served) / 3600000)} hours older than this code. Checking when the mirror last ran.`);
      out("stale=1");
    } else console.log(`Return check: ${res.status === 200 ? served == null ? "no build time on the page, no wait" : "the site serves a current page" : `HTTP ${res.status}, no wait`}.`);
  } else if (step === "ledger") {
    const { createStore } = await import("../lib/datastore.mjs");
    const body = await createStore().get("webull-paper-ledger.json");
    const missed = missedSessions(body == null ? null : JSON.parse(Buffer.from(body).toString("utf8")).lastRunIso, Date.now());
    if (missed >= 1) {
      console.log(`Return check: the mirror has missed ${missed} whole trading day${missed === 1 ? "" : "s"} and the site still runs the code from before. Waiting for a new deploy.`);
      out("hold=1");
    } else console.log("Return check: the mirror has kept running, no wait.");
  } else console.log("Return check: unknown step, no wait.");
} catch {
  // No error name here: the Update checker reads one in a log as a crash.
  console.log("Return check: could not tell, no wait.");
}
