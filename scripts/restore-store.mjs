#!/usr/bin/env node
// Put the private store back from its Mac copy, into an EMPTY place only
// (2026-12-23, docs/site-down.md "Restore").
//
//   Check the copy only:
//     node scripts/restore-store.mjs
//   See what a restore into a new local folder would write:
//     node scripts/restore-store.mjs --to-folder=DIR
//   Or into a new, empty bucket:
//     node --env-file=$HOME/.mingstreet/r2-read.env --env-file=$HOME/.mingstreet/r2-restore.env \
//       scripts/restore-store.mjs --to-bucket=NAME
//   Add --write to do it. Without it nothing is written.
//   options: --from=DIR (default ~/Mingstreet-archive)
//            --drive=DIR (the drive's copy, for old files the Mac has cleared)
//            --continue (finish a restore that stopped part-way)
//
// r2-restore.env holds a read and write key for the NEW bucket only:
// RESTORE_R2_ACCOUNT_ID, RESTORE_R2_ACCESS_KEY_ID, RESTORE_R2_SECRET_ACCESS_KEY.
// The live bucket's own key (r2-read.env) is read-only and is never used to
// write. A target that holds anything, or that is the live bucket, is
// refused before the first write (lib/store-restore.mjs).
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { checkCopy, folderStore, restoreStore } from "../lib/store-restore.mjs";
import { createStore, withPublishedGenerations } from "../lib/datastore.mjs";

const args = process.argv.slice(2);
const opt = (name) => { const a = args.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null; };
const has = (name) => args.includes(`--${name}`);
const home = (p) => resolve(String(p).replace(/^~(?=\/|$)/, homedir()));
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const stop = (msg) => { console.error(msg); process.exit(2); };

const known = /^--(check|write|continue|(from|drive|to-folder|to-bucket)=.+)$/;
const odd = args.find((a) => !known.test(a));
if (odd) stop(`Unknown option ${odd}. See the top of scripts/restore-store.mjs.`);
const from = home(opt("from") || join(homedir(), "Mingstreet-archive"));
const drive = opt("drive") ? home(opt("drive")) : null;
const folder = opt("to-folder"), bucket = opt("to-bucket");
if ([has("check"), !!folder, !!bucket].filter(Boolean).length > 1) stop("Choose one: --check, --to-folder=DIR or --to-bucket=NAME.");
if (has("write") && !folder && !bucket) stop("--write needs a place: --to-folder=DIR or --to-bucket=NAME.");

function listNames(title, names) {
  if (!names.length) return;
  console.log(`\n${title} (${names.length}):`);
  for (const n of names.slice(0, 50)) console.log(`  ${n}`);
  if (names.length > 50) console.log(`  and ${names.length - 50} more`);
}
function aboutCopy(r) {
  const age = r.copiedAtIso ? Math.floor((Date.now() - Date.parse(r.copiedAtIso)) / 86400000) : null;
  console.log(`The copy was last brought up to date ${r.copiedAtIso || "at an unknown time"}${age != null ? ` (${age} day${age === 1 ? "" : "s"} ago)` : ""}. Anything saved after that is not in it.`);
  if (r.leftOut.cleared) console.log(`${r.leftOut.cleared} archive days the site had already cleared stay out; they remain in the copy.`);
  if (r.leftOut.onDriveOnly) console.log(`${r.leftOut.onDriveOnly} old files are only on the drive now. Add --drive=DIR to include them.`);
  if (r.gone) console.log(`${r.gone} files were no longer in the store at the last copy; they are included.`);
}

try {
  if (!folder && !bucket) {
    const r = await checkCopy({ from, drive });
    console.log(`${r.ok} of ${r.files} files match their checksum (${mb(r.bytes)}).`);
    aboutCopy(r);
    listNames("Missing from the copy", r.missing);
    listNames("Damaged in the copy", r.damaged);
    process.exit(r.missing.length || r.damaged.length ? 1 : 0);
  }
  let target;
  if (folder) target = withPublishedGenerations(folderStore(home(folder)));
  else {
    if (process.env.R2_BUCKET && process.env.R2_BUCKET === bucket) stop(`${bucket} is the live bucket. A restore goes into a new, empty bucket.`);
    const need = ["RESTORE_R2_ACCOUNT_ID", "RESTORE_R2_ACCESS_KEY_ID", "RESTORE_R2_SECRET_ACCESS_KEY"].filter((k) => !process.env[k]);
    if (need.length) stop(`Missing ${need.join(", ")}: the new bucket's own key, in $HOME/.mingstreet/r2-restore.env.`);
    const account = process.env.RESTORE_R2_ACCOUNT_ID;
    target = createStore({ r2AccountId: account, r2AccessKeyId: process.env.RESTORE_R2_ACCESS_KEY_ID, r2SecretAccessKey: process.env.RESTORE_R2_SECRET_ACCESS_KEY, r2Bucket: bucket,
      // Named in full so the live store's own address can never be picked up.
      r2Endpoint: process.env.RESTORE_R2_ENDPOINT || `https://${account}.r2.cloudflarestorage.com` });
  }
  const r = await restoreStore({ from, drive, target, resume: has("continue"), dry: !has("write"), log: (m) => console.log(m) });
  if (r.dry) {
    console.log(`Nothing was written. ${r.files - r.already} files (${mb(r.bytes)} in the copy) would go into ${folder ? home(folder) : `the bucket ${bucket}`}${r.already ? `; ${r.already} are already there` : ", which is empty"}.`);
    aboutCopy(r);
    console.log("Run the same command with --write to do it.");
    process.exit(0);
  }
  console.log(`\n${r.verified} of ${r.files} files restored and read back with the right checksum (${mb(r.bytes)}).`);
  aboutCopy(r);
  listNames("Missing from the copy, not restored", r.missing);
  listNames("Damaged in the copy, not restored", r.damaged);
  listNames("Restored but read back wrong", r.mismatched);
  if (r.unexpected) console.log(`\n${r.unexpected} files in the target were not put there by this restore.`);
  if (r.complete) {
    console.log("\nThe restore is complete.");
    if (bucket) console.log(`To use it, LilSean sets R2_BUCKET (and that bucket's key) in Vercel and in the GitHub Actions secrets, then redeploys. Sign in to Schwab again after that; its sign-in is never copied.`);
  } else console.log(`\nThe restore is NOT complete. Do not point the site at it. ${r.mismatched.length || r.unexpected ? "Start again in a new, empty place." : "Fix the files named above, then run the same command with --continue."}`);
  process.exit(r.complete ? 0 : 1);
} catch (err) {
  stop(String(err?.message || err).split("\n")[0]);
}
