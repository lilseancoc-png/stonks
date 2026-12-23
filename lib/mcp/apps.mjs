// lib/mcp/apps.mjs — MCP Apps cards (2026-12-22): a small drawn card under
// three tool answers in chat apps that support the MCP Apps extension
// (io.modelcontextprotocol/ui; Claude, ChatGPT and others).
//
// How it works: a tool's definition carries `_meta.ui.resourceUri`
// (`ui://mingstreet/<card>.html`); the app reads that resource once
// (resources/read, mime `text/html;profile=mcp-app`), draws it in a sandboxed
// iframe and hands it the tool's normal result. The HTML holds no data, only
// drawing code (lib/mcp/app-cards-client.mjs); the numbers come from the same
// result the model reads, so the card can never show more than the answer.
// Apps without the extension ignore `_meta` and keep the text answer.
//
// A card is listed and readable only when its tool is in the caller's tool
// list, so the Owner cards never reach a signed-out caller. The card makes no
// network request (the default MCP Apps content policy, no domains declared),
// calls no tool and opens no link. No AI call.

import { createHash } from "node:crypto";
import { mingstreetCards } from "./app-cards-client.mjs";

export const UI_EXTENSION = "io.modelcontextprotocol/ui";
export const UI_MIME = "text/html;profile=mcp-app";
export const CARDS_VERSION = 1;

export const APP_CARDS = Object.freeze([
  {
    uri: "ui://mingstreet/price-chart.html",
    tool: "get_price_history",
    kind: "price",
    name: "price-chart",
    title: "Price chart",
    description: "Draws the closes from get_price_history with the window's high, low and change, and the 50- or 200-day average on daily bars.",
  },
  {
    uri: "ui://mingstreet/position-check.html",
    tool: "evaluate_position",
    kind: "position",
    name: "position-check",
    title: "Position check",
    description: "Owner: shows evaluate_position's hold / trim / exit verdict, P/L, breakeven, reasons and the P/L grid by stock price and date.",
  },
  {
    uri: "ui://mingstreet/game-day.html",
    tool: "sports_game_day",
    kind: "gameday",
    name: "game-day",
    title: "Game day",
    description: "Owner: one card per game from sports_game_day with the posted lines, the books' chances, the model's lean, who is out and the weather.",
  },
]);

const CSS = [
  ":root{color-scheme:light dark;--bg:var(--color-background-primary,#fff);--bg2:var(--color-background-secondary,#f5f6f8);--fg:var(--color-text-primary,#16181d);--fg2:var(--color-text-secondary,#5b6270);--line:var(--color-border-primary,#dfe2e8);--up:var(--color-text-success,#0f7b3f);--down:var(--color-text-danger,#b3261e);--warn:var(--color-text-warning,#8a5a00);--r:var(--border-radius-md,8px);font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI',sans-serif)}",
  "@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:var(--color-background-primary,#17191e);--bg2:var(--color-background-secondary,#20232a);--fg:var(--color-text-primary,#eceef2);--fg2:var(--color-text-secondary,#a3a9b5);--line:var(--color-border-primary,#30343c);--up:var(--color-text-success,#4cc38a);--down:var(--color-text-danger,#ff7b72);--warn:var(--color-text-warning,#e3b341)}}",
  ":root[data-theme=dark]{--bg:var(--color-background-primary,#17191e);--bg2:var(--color-background-secondary,#20232a);--fg:var(--color-text-primary,#eceef2);--fg2:var(--color-text-secondary,#a3a9b5);--line:var(--color-border-primary,#30343c);--up:var(--color-text-success,#4cc38a);--down:var(--color-text-danger,#ff7b72);--warn:var(--color-text-warning,#e3b341)}",
  "*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--fg)}main{padding:12px 14px;font-size:14px;line-height:1.4}",
  "h1{font-size:16px;margin:0}h2{font-size:13px;margin:12px 0 4px}.head{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}",
  ".tag{font-size:12px;color:var(--fg2)}.muted{color:var(--fg2)}.small{font-size:12px}.up{color:var(--up)}.down{color:var(--down)}",
  ".stats{display:flex;flex-wrap:wrap;gap:4px 18px;margin:8px 0}.big{display:flex;gap:8px;align-items:baseline;width:100%}.price{font-size:22px;font-weight:600;font-variant-numeric:tabular-nums}",
  ".kv{display:flex;gap:6px;font-size:13px}.kv .k{color:var(--fg2)}.kv .v{font-variant-numeric:tabular-nums;font-weight:500}",
  ".chart{width:100%;height:190px;display:block;background:var(--bg2);border-radius:var(--r)}.chart .grid{stroke:var(--line);stroke-width:1}.chart .line{fill:none;stroke:var(--fg);stroke-width:2;vector-effect:non-scaling-stroke}",
  ".chart .line.up{stroke:var(--up)}.chart .line.down{stroke:var(--down)}.chart .avg{fill:none;stroke:var(--fg2);stroke-width:1.5;stroke-dasharray:5 4;vector-effect:non-scaling-stroke}",
  ".axis{display:flex;justify-content:space-between;gap:8px;font-size:11px;color:var(--fg2);margin-top:3px}",
  ".pill{font-size:12px;font-weight:700;padding:2px 8px;border-radius:999px;border:1px solid var(--line)}.pill.hold{color:var(--up)}.pill.exit{color:var(--down)}.pill.trim{color:var(--warn)}",
  ".cols{display:flex;gap:16px;flex-wrap:wrap}.col{flex:1 1 220px}ul{margin:0;padding-left:18px}li{margin:2px 0}",
  "table.grid{border-collapse:collapse;width:100%;font-size:12px;font-variant-numeric:tabular-nums}table.grid th,table.grid td{border-bottom:1px solid var(--line);padding:3px 6px;text-align:right}table.grid th:first-child{text-align:left;font-weight:500}",
  ".plan{margin:8px 0 0}.warn{color:var(--warn);font-size:12px;margin:8px 0 0}.foot{font-size:11px;color:var(--fg2);margin:10px 0 0}",
  ".game{border:1px solid var(--line);border-radius:var(--r);padding:8px 10px;margin:8px 0}.gtop{display:flex;justify-content:space-between;gap:8px;align-items:baseline}.gtop h2{margin:0}.odds{margin:4px 0;font-variant-numeric:tabular-nums}.lean{margin:4px 0;font-weight:600}",
].join("\n");

const CLIENT = mingstreetCards.toString();

// The whole card: one HTML5 document with its style and script inline.
export function cardHtml(card) {
  const title = `Mingstreet ${card.title}`;
  return (
    "<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    `<title>${title}</title><style>${CSS}</style></head>` +
    "<body><main id=\"app\" aria-live=\"polite\"><p class=\"muted\">Waiting for the answer…</p></main>" +
    `<script>(${CLIENT})(${JSON.stringify(card.kind)});</script></body></html>`
  );
}

// Cards for a caller: those whose tool is in their tool list.
export function cardsFor(tools) {
  const names = new Set(tools.map((t) => t.name));
  return APP_CARDS.filter((c) => names.has(c.tool));
}

export function cardForUri(tools, uri) {
  return cardsFor(tools).find((c) => c.uri === uri) || null;
}

const UI_META = { prefersBorder: true };

export function cardListing(card) {
  return { uri: card.uri, name: card.name, title: card.title, description: card.description, mimeType: UI_MIME, _meta: { ui: UI_META } };
}

export function cardContents(card) {
  return { contents: [{ uri: card.uri, mimeType: UI_MIME, text: cardHtml(card), _meta: { ui: UI_META } }] };
}

// Adds the card link to a tool definition that has one. `ui/resourceUri` is
// the older spelling some apps still read.
const BY_TOOL = new Map(APP_CARDS.map((c) => [c.tool, c]));
export function withAppMeta(def) {
  const card = BY_TOOL.get(def.name);
  if (!card) return def;
  return { ...def, _meta: { ...(def._meta || {}), ui: { resourceUri: card.uri }, "ui/resourceUri": card.uri } };
}

// A short hash of every card's HTML, for the server version.
export function cardsHash(cards = APP_CARDS) {
  return createHash("sha256").update(JSON.stringify(cards.map((c) => [c.uri, c.tool, c.title, c.description, cardHtml(c)]))).digest("hex").slice(0, 10);
}
