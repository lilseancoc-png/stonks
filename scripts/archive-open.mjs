#!/usr/bin/env node
// Open a whole archived day on the Mac (2026-12-05): every data file the site
// had that day, as it was, written out as readable JSON.
//
//   node scripts/archive-open.mjs --date=2026-12-05
//   options: --kind=site|stocks|runs|all (default all)  --key=picks.json
//            --from=DIR (default ~/Mingstreet-archive)
//            --drive="/Volumes/YOUR DRIVE/Mingstreet-archive" (older days)
//            --to=DIR (default <from>/open)
//
// The site and stocks kinds store a file only on a day it changed; a day
// names every other file with the day that holds its copy (lib/data-archive-site.mjs).
// This script follows those pointers, from the Mac copy first and then the
// drive, so the folder it writes is the complete day. Runs are written per
// build: open/<date>/runs/<HH-MM ET>/<file>. A stock file stored without its
// option chains (`chainsIn`) gets them back from the chains kind that holds
// them (the close, or the day's last intraday build that has the stock), with
// `chainsFrom` naming where they came from. Reads local files only: no
// network, no store access, nothing deleted.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { archiveKey, unpackArchive } from "../lib/data-archive.mjs";
import { runFile } from "../lib/data-archive-site.mjs";
import { etClock } from "../lib/us-equity-calendar.mjs";

const safe = (key) => String(key).replace(/^_stonks\//, "private/").split("/").filter((p) => p && p !== "." && p !== "..").join("/");

export async function openDay({ date, kinds = ["site", "stocks", "runs"], key = null, roots, to, log = console.log }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) throw new Error("--date must be YYYY-MM-DD");
  const cache = new Map();
  const load = async (kind, d) => {
    const id = kind + "/" + d;
    if (cache.has(id)) return cache.get(id);
    let day = null;
    for (const root of roots) {
      try { day = unpackArchive(await readFile(join(root, "raw", archiveKey(kind, d)))); break; } catch { /* next root */ }
    }
    cache.set(id, day);
    return day;
  };
  const out = { written: 0, missing: [], kinds: {} };
  // Put a stock file's option chains back (see the header).
  const withChains = async (value, k, d) => {
    if (!value || typeof value !== "object" || typeof value.chainsIn !== "string") return value;
    const sym = String(k).replace(/\.json$/, "");
    const intraday = value.chainsIn.startsWith("chains-intraday");
    const src = await load(intraday ? "chains-intraday" : "chains", d);
    let snap = null, at = null;
    if (intraday) {
      for (const r of src?.runs || []) if (r?.symbols?.[sym]) { snap = r.symbols[sym]; at = r.at; }
    } else if (src?.symbols?.[sym]) { snap = src.symbols[sym]; at = src.at || null; }
    if (!snap?.chains) { out.missing.push(`stocks ${k} option chains (${intraday ? "chains-intraday" : "chains"} ${d})`); return value; }
    const { chainsIn, ...rest } = value;
    return { ...rest, chains: snap.chains, chainsFrom: { kind: intraday ? "chains-intraday" : "chains", date: d, at } };
  };
  const write = async (rel, value, isText) => {
    const file = join(to, date, rel);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, isText ? String(value) : JSON.stringify(value, null, 2) + "\n");
    out.written++;
  };
  for (const kind of kinds) {
    const day = await load(kind, date);
    if (!day) { out.kinds[kind] = "not on this Mac or drive"; continue; }
    if (kind === "runs") {
      let n = 0;
      for (const r of day.runs || []) {
        const c = etClock(Date.parse(r.at));
        const stamp = `${String(Math.floor(c.minute / 60)).padStart(2, "0")}-${String(c.minute % 60).padStart(2, "0")} ET`;
        for (const k of Object.keys(r.sha || {})) {
          if (key && k !== key) continue;
          const v = runFile(day, r.at, k);
          if (v === undefined) { out.missing.push(`runs ${r.at} ${k}`); continue; }
          await write(`runs/${stamp}/${safe(k)}`, v, typeof v === "string" && (r.text || []).includes(k));
          n++;
        }
      }
      out.kinds.runs = `${(day.runs || []).length} builds, ${n} files`;
      continue;
    }
    let n = 0;
    for (const k of Object.keys(day.sha || {}).sort()) {
      if (key && k !== key) continue;
      let holder = day;
      const ref = day.files && Object.prototype.hasOwnProperty.call(day.files, k) ? null : day.same?.[k];
      if (ref) holder = await load(kind, ref);
      if (!holder?.files || !Object.prototype.hasOwnProperty.call(holder.files, k)) { out.missing.push(`${kind} ${k} (copy kept on ${ref || date})`); continue; }
      const isText = (holder.text || []).includes(k);
      const value = kind === "stocks" && !isText ? await withChains(holder.files[k], k, ref || date) : holder.files[k];
      await write(`${kind}/${safe(k)}`, value, isText);
      n++;
    }
    out.kinds[kind] = `${n} files`;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const a = args.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : dflt; };
  const home = (p) => resolve(String(p).replace(/^~(?=\/|$)/, homedir()));
  const from = home(opt("from", join(homedir(), "Mingstreet-archive")));
  const drive = opt("drive", null);
  const kindArg = opt("kind", "all");
  const kinds = kindArg === "all" ? ["site", "stocks", "runs"] : kindArg.split(",");
  if (kinds.some((k) => !["site", "stocks", "runs"].includes(k))) { console.error("--kind must be site, stocks, runs or all"); process.exit(2); }
  const to = home(opt("to", join(from, "open")));
  try {
    const res = await openDay({ date: opt("date", null), kinds, key: opt("key", null), roots: [from, ...(drive ? [home(drive)] : [])], to });
    for (const [k, v] of Object.entries(res.kinds)) console.log(`${k}: ${v}`);
    if (res.missing.length) {
      console.log(`${res.missing.length} files point to a day that is not here${drive ? "" : " (add --drive=... if older days are on the drive)"}:`);
      for (const m of res.missing.slice(0, 20)) console.log("  " + m);
    }
    console.log(`Wrote ${res.written} files to ${join(to, opt("date", ""))}`);
    if (res.missing.length) process.exitCode = 1;
  } catch (err) { console.error(String(err?.message || err)); process.exit(2); }
}
