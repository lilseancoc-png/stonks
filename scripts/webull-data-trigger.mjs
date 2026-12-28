// TEMPORARY key check (not for merge). Prints fixed words, HTTP statuses and
// counts only: never a value, a length, a quote or an account detail.
import { createTastyClient, parseTastyCredentials, tastyOptionSymbol } from "../lib/tastytrade.mjs";
import { createAlpacaClient } from "../lib/alpaca/client.mjs";
import { createOpenAiClient, openaiFallbackEnabled, openaiModels } from "./insight-provider.mjs";

const say = (name, text) => console.log(`CHECK ${name}: ${text}`);
const code = (err) => {
  const m = String(err?.message || "");
  const http = m.match(/HTTP (\d{3})/);
  const kind = m.match(/\(([a-z_]+(?:\/[a-z_]+)?)(?:, account limit)?\)/);
  return `${http ? `HTTP ${http[1]}` : String(err?.name || "error")}${kind ? ` ${kind[1]}` : ""}`;
};
const status = async (url, headers) => {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch (err) { return { status: 0, body: null, why: err?.name }; }
};

// ChatGPT backup: is the key saved, does OpenAI accept it, can it pay for a call?
const raw = process.env.OPENAI_API_KEY || "";
if (!raw.trim()) say("chatgpt", "no key saved on GitHub under OPENAI_API_KEY");
else {
  const k = raw.trim();
  say("chatgpt", `key saved; ${/^sk-[A-Za-z0-9_-]+$/.test(k) ? "looks like a secret key" : /OPENAI_API_KEY\s*=/.test(k) ? "the name is saved in front of the key" : "does not look like a plain secret key"}; backup ${openaiFallbackEnabled(process.env) ? "on" : "switched off"}`);
  const list = await status("https://api.openai.com/v1/models", { authorization: `Bearer ${k}` });
  const ids = new Set((list.body?.data || []).map((m) => m.id));
  const want = Object.values(openaiModels(process.env));
  say("chatgpt", `sign-in ${list.status === 200 ? "accepted" : `refused (HTTP ${list.status})`}; models the site uses: ${want.map((m) => `${m} ${ids.has(m) ? "yes" : "no"}`).join(", ")}`);
  for (const model of want) {
    try {
      const r = await createOpenAiClient(60000).generateContent({ model, contents: "Reply with the one word OK.", config: { maxOutputTokens: 16 } });
      say("chatgpt", `${model} answered: ${/ok/i.test(String(r?.text || "")) ? "yes" : "an empty or odd answer"}`);
    } catch (err) { say("chatgpt", `${model} failed: ${code(err)}`); }
  }
}

// tastytrade: does the login on GitHub return live option quotes right now?
{
  const c = createTastyClient({ creds: parseTastyCredentials(process.env), maxCalls: 6 });
  if (!c.ready) say("tastytrade", "no login on GitHub");
  else {
    try { const m = await c.marketMetrics(["SPY"]); say("tastytrade", `volatility read ${Object.keys(m?.rows || m || {}).length ? "returned" : "empty"}`); } catch (err) { say("tastytrade", `volatility read failed: ${code(err)}${/token exchange/i.test(err.message) ? " at the login step" : ""}`); }
    const opts = [tastyOptionSymbol("NVDA", "2027-01-15", "call", 200), tastyOptionSymbol("SPY", "2027-01-15", "call", 700)];
    const r = await c.quotes({ equity: ["NVDA", "SPY"], option: opts });
    try { await c.get("/market-data/by-type?equity=SPY"); say("tastytrade", "one-stock price read: accepted"); } catch (err) { say("tastytrade", `one-stock price read: ${code(err)}, reason ${/not.?permitted/i.test(err.message) ? "not permitted" : /scope/i.test(err.message) ? "scope" : /fund/i.test(err.message) ? "account not funded" : /forbidden/i.test(err.message) ? "forbidden" : "other"}`); }
    const age = (s) => { const t = Date.parse(r.rows?.[s]?.updatedAt || ""); return Number.isFinite(t) ? `${Math.round((Date.now() - t) / 3600000)} h old` : "no time"; };
    for (const s of ["NVDA", "SPY", ...opts]) say("tastytrade", `${s.trim().length > 6 ? "option" : "stock"} quote ${r.rows?.[s] ? `returned, ${age(s)}` : "missing"}`);
    say("tastytrade", `errors: ${(r.errors || []).map((e) => code({ message: e, name: "failed" }) + (/token exchange/i.test(e) ? " at the login step" : " at the price step")).join("; ") || "none"}`);
  }
}

// Alpaca, Claude and Gemini: is each key accepted? (list reads, free)
{
  const a = createAlpacaClient({ env: process.env, maxCalls: 2 });
  if (!a.ok) say("alpaca", "no key"); else { const r = await a.data("/v1beta1/news", { limit: 1 }); say("alpaca", r.status === 200 ? "accepted" : `HTTP ${r.status}`); }
  const c = await status("https://api.anthropic.com/v1/models?limit=1", { "x-api-key": (process.env.ANTHROPIC_API_KEY || "").trim(), "anthropic-version": "2023-06-01" });
  say("claude", c.status === 200 ? "accepted" : `HTTP ${c.status}`);
  const g = await status("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { "x-goog-api-key": (process.env.GEMINI_API_KEY || "").trim() });
  say("gemini", g.status === 200 ? "accepted" : `HTTP ${g.status}`);
}
