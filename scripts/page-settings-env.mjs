// The first import of regen-static.mjs: puts the Owner's saved settings in
// process.env before the render files read their switches (lib/page-settings.mjs).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OWNER_SETTINGS_APPLIED_KEY, OWNER_SETTINGS_KEY } from "../lib/owner-settings.mjs";
import { PAGE_SWITCH_OFF, applyPageSettings } from "../lib/page-settings.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } };
try {
  const data = (key) => read(resolve(ROOT, process.env.OWNER_SETTINGS_DATA_DIR || "data", key));
  const files = [...new Set(Object.values(PAGE_SWITCH_OFF).map((s) => s.file))];
  const { from, applied } = applyPageSettings({
    raw: data(OWNER_SETTINGS_KEY), report: data(OWNER_SETTINGS_APPLIED_KEY),
    pages: Object.fromEntries(files.map((f) => [f, read(resolve(ROOT, f))])),
  });
  const list = Object.entries(applied).map(([k, v]) => `${k}=${v}`).join(", ");
  console.log(from !== "page" ? `page settings${from === "report" ? " (as the build used them)" : ""}: ${list || "all defaults"}` : `page settings: no settings file, page switches kept as they are${list ? ` (${list})` : ""}`);
} catch (err) {
  // Never block a render over the settings.
  console.warn(`page settings: ignored (${String(err?.message || err)})`);
}
