// Start one workflow from another, asking again when GitHub fails to answer
// (lib/workflow-start.mjs). Used by daily.yml to start the Webull mirror.
//
//   node scripts/start-workflow.mjs webull-mirror.yml follow_ups=4
//
// Exits 1 when the run was not started. The repo is public: the log holds the
// workflow name and HTTP statuses only.

import { startWorkflow } from "../lib/workflow-start.mjs";

const [workflow, ...pairs] = process.argv.slice(2);
const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
if (!/^[\w.-]+\.yml$/.test(workflow || "") || pairs.some((p) => !/^\w+=/.test(p))) {
  console.error("start-workflow: usage: start-workflow.mjs <file>.yml [input=value ...]");
  process.exit(1);
}
if (!repo || !token) { console.error("start-workflow: no repository or token; nothing started."); process.exit(1); }

const { ok } = await startWorkflow({
  repo, token, workflow,
  ref: process.env.GITHUB_REF_NAME || "main",
  inputs: Object.fromEntries(pairs.map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)])),
  api: process.env.GITHUB_API_URL || "https://api.github.com",
});
process.exitCode = ok ? 0 : 1;
