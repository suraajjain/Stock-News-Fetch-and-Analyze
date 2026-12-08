// NSE data through the relay.
import { parseExchangeDate, nseDate, hashStr, parseCSV } from "./util.js";

export const ENDPOINTS = {
  ann: (from, to) =>
    `https://www.nseindia.com/api/corporate-announcements?index=equities&from_date=${nseDate(from)}&to_date=${nseDate(to)}`,
  rss: "https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml",
  actions: (from, to) =>
    `https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date=${nseDate(from)}&to_date=${nseDate(to)}`,
  equityList: "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv",
  sectorLists: [
    "https://nsearchives.nseindia.com/content/indices/ind_niftytotalmarket_list.csv",
    "https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv",
  ],
};

export class Relay {
  constructor(base, key) {
    this.base = (base || "").trim().replace(/\/+$/, "");
    this.key = (key || "").trim();
  }
  async raw(target, { timeout = 45000 } = {}) {
    if (!this.base) throw new Error("Relay URL is not set (Settings → Relay).");
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(`${this.base}/?url=${encodeURIComponent(target)}`, {
        signal: ctl.signal,
        headers: this.key ? { "X-App-Key": this.key } : {},
        cache: "no-store",
      });
      if (!r.ok) {
        const fromNse = r.headers.get("X-Upstream-Status");
        throw new Error(fromNse ? `NSE refused (HTTP ${r.status})` : `Relay refused (HTTP ${r.status})`);
      }
      return r;
    } catch (e) {
      if (e.name === "AbortError") throw new Error("Timed out waiting for NSE");
      throw e;
    } finally {
      clearTimeout(t);
    }
  }
  async json(target, opts) {
    const txt = await (await this.raw(target, opts)).text();
    try { return JSON.parse(txt); } catch { throw new Error("NSE sent a web page instead of data (blocked)"); }
  }
  async text(target, opts) {
    return (await this.raw(target, opts)).text();
  }
  async ping() {
    if (!this.base) throw new Error("Relay URL is empty");
    const r = await fetch(`${this.base}/?ping=1`, { headers: this.key ? { "X-App-Key": this.key } : {} });
    if (!r.ok) throw new Error("Relay answered HTTP " + r.status);
  }
}

const pick = (o, ...keys) => {
  for (const k of keys) if (o[k] != null && String(o[k]).trim() !== "" && String(o[k]).trim() !== "-") return String(o[k]).trim();
  return "";
};

// NSE attachment names usually start with the symbol: .../corporate/TCS_09102026170419_Intimation.pdf
export function symbolFromPdf(url) {
  const m = /\/corporate\/(?:[^/]+\/)*([A-Z0-9][A-Z0-9&\-]*)_\d{6,}/i.exec(url || "");
  return m ? m[1].toUpperCase() : "";
}
// Same filing gets the same id whether it came from the API or the RSS feed.
const idFor = (pdf, fallback) => "NSE:" + (pdf ? pdf.split("?")[0].split("/").pop() : fallback);

export function normApi(it) {
  const ts = parseExchangeDate(pick(it, "an_dt", "sort_date", "dt", "exchdisstime"));
  const pdf = pick(it, "attchmntFile");
  return {
    id: idFor(pdf, pick(it, "seq_id") || hashStr(pick(it, "symbol") + ts + pick(it, "desc"))),
    ts,
    symbol: pick(it, "symbol").toUpperCase() || symbolFromPdf(pdf),
    name: pick(it, "sm_name"),
    isin: pick(it, "sm_isin").toUpperCase(),
    subject: pick(it, "desc"),
    detail: pick(it, "attchmntText"),
    sectorRaw: pick(it, "smIndustry"),
    pdfUrl: pdf,
  };
}

export function normRss(item) {
  const g = (tag) => (item.getElementsByTagName(tag)[0]?.textContent || "").trim();
  const link = g("link");
  const title = g("title");
  const desc = g("description").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const pdf = /\.(pdf|zip|xml)($|\?)/i.test(link) ? link : "";
  let subject = desc, detail = "";
  const m = /^(.{3,160}?)\s*[|:–-]\s+(.+)$/.exec(desc);
  if (m && desc.length > 160) { subject = m[1]; detail = m[2]; }
  return {
    id: idFor(pdf, "rss" + hashStr(link + title + g("pubDate"))),
    ts: parseExchangeDate(g("pubDate")),
    symbol: symbolFromPdf(pdf),
    name: title.replace(/\s*-\s*$/, ""),
    isin: "",
    subject: subject.slice(0, 300),
    detail: detail.slice(0, 600),
    sectorRaw: "",
    pdfUrl: pdf,
  };
}

export async function fetchAnnouncements(relay, from, to, log) {
  try {
    const data = await relay.json(ENDPOINTS.ann(from, to));
    const arr = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
    log?.(`NSE data feed: ${arr.length} announcements`);
    return { items: arr.map(normApi).filter((a) => a.ts), via: "api" };
  } catch (e) {
    log?.(`NSE data feed unavailable (${e.message}) → using NSE RSS feed`, "warn");
    const xml = await relay.text(ENDPOINTS.rss);
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const items = [...doc.getElementsByTagName("item")].map(normRss).filter((a) => a.ts);
    log?.(`NSE RSS feed: ${items.length} announcements`);
    return { items, via: "rss" };
  }
}

// Past dates: only NSE's full data feed has history (RSS holds just the latest filings).
// Fetched one day at a time so big ranges don't time out.
export const HISTORY_BLOCKED_MSG =
  "Old dates need NSE's full data feed, which NSE is blocking for this relay. Run the local relay on your laptop (see README) and try again.";
export async function fetchDay(relay, dayStart) {
  let data;
  try {
    data = await relay.json(ENDPOINTS.ann(dayStart, dayStart), { timeout: 60000 });
  } catch (e) {
    if (/refused|blocked|web page/i.test(e.message)) throw new Error(HISTORY_BLOCKED_MSG);
    throw e;
  }
  const arr = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
  return arr.map(normApi).filter((a) => a.ts);
}

export function normAction(it) {
  const exDate = parseExchangeDate(pick(it, "exDate", "exdate"));
  const purpose = pick(it, "subject", "purpose");
  const symbol = pick(it, "symbol").toUpperCase();
  return {
    id: `NSE:${symbol}|${purpose}|${exDate}`,
    symbol, name: pick(it, "comp", "companyName"), isin: pick(it, "isin").toUpperCase(),
    purpose, exDate,
    recordDate: parseExchangeDate(pick(it, "recDate", "recordDate")),
  };
}
export async function fetchActions(relay, from, to) {
  const d = await relay.json(ENDPOINTS.actions(from, to));
  const arr = Array.isArray(d) ? d : d?.data || [];
  return arr.map(normAction).filter((a) => a.exDate);
}

// Stock list: symbol ↔ name ↔ ISIN, plus sector for most traded companies
export async function fetchStockList(relay, log) {
  const by = new Map();
  const rows = parseCSV(await relay.text(ENDPOINTS.equityList, { timeout: 90000 }));
  for (const it of rows) {
    const g = (k) => (it[k] ?? it[" " + k] ?? "").trim();
    const isin = g("ISIN NUMBER").toUpperCase();
    const sym = g("SYMBOL").toUpperCase();
    if (!sym) continue;
    by.set(sym, { key: sym, symbol: sym, name: g("NAME OF COMPANY"), isin, sector: "" });
  }
  log?.(`NSE stock list: ${by.size} companies`);
  for (const url of ENDPOINTS.sectorLists) {
    try {
      const list = parseCSV(await relay.text(url, { timeout: 60000 }));
      let n = 0;
      for (const it of list) {
        const sym = (it.Symbol || "").toUpperCase();
        if (!sym || !it.Industry) continue;
        const r = by.get(sym) || { key: sym, symbol: sym, name: it["Company Name"], isin: (it["ISIN Code"] || "").toUpperCase() };
        r.sector = it.Industry;
        by.set(sym, r);
        n++;
      }
      log?.(`NSE sector list: ${n} companies with sector`);
      if (n) break;
    } catch (e) { log?.("Sector list failed: " + e.message, "warn"); }
  }
  return [...by.values()];
}
