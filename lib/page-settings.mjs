// The Owner's settings for a page render (2026-12-28). build.mjs gets them from
// scripts/owner-settings-env.mjs, but regen-static.mjs renders the same page
// files again at the end of every build and after every scan. It reads them
// through scripts/page-settings-env.mjs, or a page switch turned off on the
// Settings page would be back on an hour later.
import { applyOwnerSettingsToEnv } from "./owner-settings.mjs";

// What a rendered file says while a page switch is off. A new switch that is
// read at render time needs a line here.
export const PAGE_SWITCH_OFF = {
  SITE_SEARCH_WORDS: { file: "app.js", says: "var SITE_SEARCH = null;" },
};

// The page switches that are off on the rendered files, given as { name: text }.
export function pageSwitchesOff(pages) {
  return Object.keys(PAGE_SWITCH_OFF).filter((key) => {
    const { file, says } = PAGE_SWITCH_OFF[key];
    return String(pages?.[file] ?? "").includes(says);
  });
}

// Copy the saved settings into env. `raw` is owner-settings.json. The main build
// empties data/ and doesn't write that file back, so its own last render finds
// only the build's report of what it used (`report`, owner-settings-applied.json).
// With neither, what the Owner chose is unknown, and a page switch stays the way
// the page has it now. A key already set in env wins, as in the build.
export function applyPageSettings({ raw, report, pages, env = process.env }) {
  for (const [from, text, field] of [["settings", raw, "values"], ["report", report, "applied"]]) {
    let values = null;
    try { values = JSON.parse(text)?.[field]; } catch { values = null; }
    if (values && typeof values === "object") return { from, applied: applyOwnerSettingsToEnv({ values }, env).applied };
  }
  const kept = pageSwitchesOff(pages).filter((key) => !String(env[key] ?? "").trim());
  for (const key of kept) env[key] = "0";
  return { from: "page", applied: Object.fromEntries(kept.map((key) => [key, false])) };
}
