// Which stocks each covered stock is held against in "What is driving this
// stock" (lib/stock-drivers.mjs, 2026-12-28).
//
// Broad sector funds were tried first and hide too much: on Dec 3, 2026 five
// cybersecurity stocks rose 10% to 14% while the software fund rose 2%, so
// each looked like it had moved on its own. They also hold the stock itself
// (NVDA is about a fifth of SMH). Small hand-made groups explain more of a
// stock's daily moves on days the fit had not seen: 6 points more than the
// fund without the stock in it (median, 76% of 68 stocks, Nov 2024 to Nov
// 2026) and 1.6 points more in the two years before (64%). The daily group
// move is the MEDIAN of the peers, so one takeover jump never moves a group;
// that also fit better than the mean. Test: docs/stock-drivers.md "Groups".
//
// Peers can be covered stocks or names from the wide list (lib/wide-tier.mjs).
// `fund` is used where no peer list came close: TSM (SMH) and BABA (KWEB).
// Changing a group changes past labels, so bump STOCK_DRIVERS_VERSION too.

const L = (s) => Object.freeze(s.split(" "));
export const DRIVER_GROUPS = Object.freeze({
  chips: { label: "AI and logic chips", peers: L("NVDA AMD AVGO TSM MRVL ARM INTC QCOM") },
  foundry: { label: "Chip stocks (SMH)", fund: "SMH", peers: L("SMH") },
  analog: { label: "Analog chips", peers: L("TXN ADI NXPI MCHP ON QCOM") },
  memory: { label: "Memory and storage", peers: L("MU SNDK WDC STX") },
  chipgear: { label: "Chip equipment", peers: L("AMAT ASML LRCX KLAC TER") },
  cyber: { label: "Cybersecurity", peers: L("CRWD PANW FTNT ZS OKTA") },
  software: { label: "Business software", peers: L("CRM ADBE NOW INTU TEAM WDAY") },
  data: { label: "Data and AI software", peers: L("SNOW PLTR DDOG SHOP NOW") },
  platforms: { label: "Big tech platforms", peers: L("MSFT GOOGL AMZN META AAPL") },
  aicloud: { label: "AI cloud", peers: L("ORCL CRWV NVDA MSFT") },
  ailab: { label: "AI models and cloud", peers: L("MSFT GOOGL PLTR SNOW CRWV") },
  servers: { label: "Servers and networking", peers: L("ANET CSCO DELL HPE SMCI CIEN") },
  itservices: { label: "IT services", peers: L("ACN IBM CTSH IT") },
  banks: { label: "Big banks", peers: L("JPM BAC C WFC USB PNC") },
  wallstreet: { label: "Wall Street and brokers", peers: L("GS MS SCHW HOOD IBKR") },
  brokers: { label: "Banks and brokers", peers: L("MS GS JPM BAC IBKR") },
  cards: { label: "Card networks and lenders", peers: L("V MA AXP COF PYPL") },
  lenders: { label: "Card lenders and banks", peers: L("JPM COF BAC V MA SYF") },
  pharma: { label: "Drug makers", peers: L("LLY MRK NVO PFE BMY ABBV JNJ AMGN") },
  biotech: { label: "Biotech", peers: L("MRNA REGN VRTX GILD BIIB") },
  insurers: { label: "Health insurers", peers: L("UNH ELV CI HUM CNC CVS") },
  discount: { label: "Big stores", peers: L("COST TGT KR DG PG KO") },
  club: { label: "Big stores and staples", peers: L("WMT TGT KR PG KO PEP") },
  stores: { label: "Big stores", peers: L("WMT COST KR DG DLTR") },
  home: { label: "Home improvement and housing", peers: L("HD LOW SHW DHI LEN") },
  restaurants: { label: "Restaurants", peers: L("SBUX MCD CMG YUM DRI") },
  apparel: { label: "Apparel", peers: L("NKE LULU DECK RL TPR") },
  cars: { label: "Cars", peers: L("TSLA GM F") },
  aerospace: { label: "Aerospace and defense", peers: L("BA GE RTX HWM LMT") },
  space: { label: "Space and defense", peers: L("ASTS BA LMT NOC GE") },
  rides: { label: "Rides, delivery and travel", peers: L("UBER DASH ABNB BKNG EXPE") },
  media: { label: "Streaming and media", peers: L("NFLX DIS LYV FOXA TTWO") },
  power: { label: "Power producers", peers: L("VST CEG NRG") },
  datacenter: { label: "Data center power gear", peers: L("VRT ETN GEV PWR BE HUBB") },
  china: { label: "China internet (KWEB)", fund: "KWEB", peers: L("KWEB") },
});

export const DRIVER_GROUP_OF = Object.freeze({
  NVDA: "chips", AMD: "chips", AVGO: "chips", MRVL: "chips", ARM: "chips", INTC: "chips", QCOM: "chips", TSM: "foundry",
  TXN: "analog", MU: "memory", SNDK: "memory", WDC: "memory", AMAT: "chipgear", ASML: "chipgear",
  CRWD: "cyber", PANW: "cyber", FTNT: "cyber", ZS: "cyber", OKTA: "cyber",
  CRM: "software", ADBE: "software", NOW: "software", INTU: "software", TEAM: "software",
  SNOW: "data", PLTR: "data", SHOP: "data",
  MSFT: "platforms", GOOGL: "platforms", AMZN: "platforms", META: "platforms", AAPL: "platforms",
  ORCL: "aicloud", CRWV: "aicloud", ANT: "ailab",
  ANET: "servers", CSCO: "servers", DELL: "servers", ACN: "itservices", IBM: "itservices",
  JPM: "banks", BAC: "banks", C: "banks", GS: "wallstreet", MS: "wallstreet", HOOD: "wallstreet", SCHW: "brokers",
  V: "cards", MA: "cards", AXP: "lenders",
  LLY: "pharma", MRK: "pharma", NVO: "pharma", MRNA: "biotech", UNH: "insurers",
  WMT: "discount", COST: "club", TGT: "stores", HD: "home", SBUX: "restaurants", NKE: "apparel",
  TSLA: "cars", BA: "aerospace", SPCX: "space", UBER: "rides", NFLX: "media", DIS: "media",
  VST: "power", VRT: "datacenter", BE: "datacenter", BABA: "china",
});

// Funds that sit in the covered list under a sector label.
export const DRIVER_SKIP = Object.freeze(["DRAM"]);

// The group for one stock: { key, label, fund, peers } without the stock
// itself. A covered stock added without a group borrows `fallback` ({ label,
// members }), so it still gets a read; the smoke test asks for a real one.
export function driverGroupOf(sym, fallback = null) {
  const key = DRIVER_GROUP_OF[sym];
  if (key) {
    const g = DRIVER_GROUPS[key];
    return { key, label: g.label, fund: g.fund || null, peers: g.peers.filter((s) => s !== sym) };
  }
  const f = typeof fallback === "function" ? fallback(sym) : fallback;
  const peers = (f?.members || []).filter((s) => s !== sym);
  return peers.length ? { key: null, label: f.label || "Its group", fund: null, peers } : null;
}
