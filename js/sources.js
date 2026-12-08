// Fetching from NSE and BSE through the relay.
import { parseExchangeDate, nseDate, bseDate, sleep, hashStr, parseCSV, startOfDayIST } from "./util.js";

export const ENDPOINTS = {
  nseAnn: (from, to) =>
    `https://www.nseindia.com/api/corporate-announcements?index=equities&from_date=${nseDate(from)}&to_date=${nseDate(to)}`,
  nseRss: "https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml",
  nseActions: (from, to) =>
    `https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date=${nseDate(from)}&to_date=${nseDate(to)}`,
  bseAnn: (from, to, page) =>
    `https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=${page}&strCat=-1&strPrevDate=${bseDate(from)}&strScrip=&strSearch=P&strToDate=${bseDate(to)}&strType=C&subcategory=-1`,
  bseActions: (from, to) =>
    `https://api.bseindia.com/BseIndiaAPI/api/DefaultData/w?Fdate=${bseDate(from)}&Purposecode=&TDate=${bseDate(to)}&ddlcategorys=E&ddlindustrys=&scripcode=&segment=0&strSearch=S`,
  bseScrips: "https://api.bseindia.com/BseIndiaAPI/api/ListofScripData/w?Group=&Scripcode=&industry=&segment=Equity&status=Active",
  bsePdf: (name, hist) => `https://www.bseindia.com/xml-data/corpfiling/${hist ? "AttachHis" : "AttachLive"}/${encodeURIComponent(name)}`,
  nseEquityList: "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv",
  nseSectorLists: [
    "https://nsearchives.nseindia.com/content/indices/ind_niftytotalmarket_list.csv",
    "https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv",
  ],
};

export class Relay {
  constructor(base, key) {
    this.base = (base || "").trim().replace(/\/+$/, "");
    this.key = (key || "").trim();
  }
  url(target) {
    return `${this.base}/?url=${encodeURIComponent(target)}`;
  }
  async raw(target, { timeout = 45000, retries = 1 } = {}) {
    if (!this.base) throw new Error("Relay URL is not set. Open Data & settings → Relay.");
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeout);
      try {
        const r = await fetch(this.url(target), {
          signal: ctl.signal,
          headers: this.key ? { "X-App-Key": this.key } : {},
          cache: "no-store",
        });
        clearTimeout(t);
        if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(target).hostname}`);
        return r;
      } catch (e) {
        clearTimeout(t);
        lastErr = e.name === "AbortError" ? new Error("Timed out: " + new URL(target).hostname) : e;
        if (attempt < retries) await sleep(1200);
      }
    }
    throw lastErr;
  }
  async json(target, opts) {
    const r = await this.raw(target, opts);
    const txt = await r.text();
    try {
      return JSON.parse(txt);
    } catch {
      throw new Error(`Not JSON from ${new URL(target).hostname} (site may be blocking the relay)`);
    }
  }
  async text(target, opts) {
    return (await this.raw(target, opts)).text();
  }
  async buffer(target, opts) {
    return (await this.raw(target, opts)).arrayBuffer();
  }
  async ping() {
    if (!this.base) throw new Error("Relay URL is empty");
    const r = await fetch(`${this.base}/?ping=1`, { headers: this.key ? { "X-App-Key": this.key } : {} });
    if (!r.ok) throw new Error("Relay answered HTTP " + r.status);
    return true;
  }
}

const pick = (o, ...keys) => {
  for (const k of keys) if (o[k] != null && String(o[k]).trim() !== "") return String(o[k]).trim();
  return "";
};

// ---------- Announcements ----------
export function normNse(it) {
  const ts = parseExchangeDate(pick(it, "an_dt", "sort_date", "dt", "exchdisstime"));
  const pdf = pick(it, "attchmntFile");
  const id = "NSE:" + (pick(it, "seq_id") || hashStr(pick(it, "symbol") + ts + pick(it, "desc") + pdf));
  return {
    id, exchange: "NSE", ts,
    symbol: pick(it, "symbol").toUpperCase(),
    name: pick(it, "sm_name"),
    isin: pick(it, "sm_isin").toUpperCase(),
    bseCode: "",
    subject: pick(it, "desc"),
    detail: pick(it, "attchmntText"),
    exCategory: "",
    sectorRaw: pick(it, "smIndustry"),
    pdfUrl: pdf && pdf !== "-" ? pdf : "",
    pdfAlt: "",
    status: pdf && pdf !== "-" ? "pending" : "nopdf",
  };
}

export function normBse(it) {
  const ts = parseExchangeDate(pick(it, "DissemDT", "NEWS_DT", "News_submission_dt", "DT_TM"));
  const att = pick(it, "ATTACHMENTNAME");
  const hist = String(it.PDFFLAG) === "1";
  return {
    id: "BSE:" + (pick(it, "NEWSID") || hashStr(pick(it, "SCRIP_CD") + ts + pick(it, "NEWSSUB"))),
    exchange: "BSE", ts,
    symbol: "",
    name: pick(it, "SLONGNAME"),
    isin: "",
    bseCode: pick(it, "SCRIP_CD"),
    subject: pick(it, "NEWSSUB", "HEADLINE"),
    detail: pick(it, "HEADLINE", "MORE"),
    exCategory: [pick(it, "CATEGORYNAME"), pick(it, "SUBCATNAME")].filter((x) => x && x !== "-").join(" / "),
    sectorRaw: "",
    pdfUrl: att ? ENDPOINTS.bsePdf(att, hist) : "",
    pdfAlt: att ? ENDPOINTS.bsePdf(att, !hist) : "",
    status: att ? "pending" : "nopdf",
  };
}

export function normNseRss(item) {
  const g = (tag) => (item.querySelector(tag)?.textContent || "").trim();
  const link = g("link");
  const title = g("title");
  const desc = g("description");
  return {
    id: "NSE:rss:" + hashStr(link + title),
    exchange: "NSE",
    ts: parseExchangeDate(g("pubDate")),
    symbol: "", name: title.replace(/\s*-\s*$/, ""), isin: "", bseCode: "",
    subject: desc.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 400),
    detail: "", exCategory: "", sectorRaw: "",
    pdfUrl: /\.pdf($|\?)/i.test(link) ? link : "",
    pdfAlt: "",
    status: /\.pdf($|\?)/i.test(link) ? "pending" : "nopdf",
  };
}

export async function fetchNseAnnouncements(relay, from, to, log) {
  try {
    const data = await relay.json(ENDPOINTS.nseAnn(from, to));
    const arr = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
    log?.(`NSE: ${arr.length} announcements received`);
    return { items: arr.map(normNse).filter((a) => a.ts), via: "api" };
  } catch (e) {
    log?.(`NSE API failed (${e.message}). Trying NSE RSS feed…`, "warn");
    const xml = await relay.text(ENDPOINTS.nseRss);
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const items = [...doc.querySelectorAll("item")].map(normNseRss).filter((a) => a.ts);
    log?.(`NSE RSS: ${items.length} items (RSS has fewer fields; script found from text)`);
    return { items, via: "rss" };
  }
}

export async function fetchBseAnnouncements(relay, from, to, cutoff, maxPages, log, shouldStop) {
  const out = [];
  let total = Infinity;
  for (let page = 1; page <= maxPages; page++) {
    if (shouldStop?.()) break;
    const data = await relay.json(ENDPOINTS.bseAnn(from, to, page));
    const rows = Array.isArray(data?.Table) ? data.Table : Array.isArray(data) ? data : [];
    if (page === 1) {
      const rc = data?.Table1?.[0]?.ROWCNT;
      if (rc) total = Number(rc);
    }
    if (!rows.length) break;
    const norm = rows.map(normBse).filter((a) => a.ts);
    out.push(...norm);
    log?.(`BSE: page ${page} → ${out.length}${isFinite(total) ? " of " + total : ""}`);
    const oldest = Math.min(...norm.map((a) => a.ts));
    if (oldest < cutoff) break;
    if (out.length >= total) break;
    await sleep(300);
  }
  return out;
}

// ---------- Corporate actions ----------
export function normNseAction(it) {
  const exDate = parseExchangeDate(pick(it, "exDate", "exdate"));
  const purpose = pick(it, "subject", "purpose");
  const symbol = pick(it, "symbol").toUpperCase();
  return {
    id: `NSE:${symbol}|${purpose}|${exDate}`,
    exchange: "NSE", symbol, name: pick(it, "comp", "companyName"), isin: pick(it, "isin").toUpperCase(), bseCode: "",
    purpose, exDate,
    recordDate: parseExchangeDate(pick(it, "recDate", "recordDate")),
    extra: pick(it, "faceVal") ? `FV ${pick(it, "faceVal")}` : "",
  };
}
export function normBseAction(it) {
  const exDate = parseExchangeDate(pick(it, "Ex_date", "exdate", "EX_DATE"));
  const purpose = pick(it, "Purpose", "purpose");
  const code = pick(it, "scrip_code", "SCRIP_CODE", "Scrip_Code");
  return {
    id: `BSE:${code}|${purpose}|${exDate}`,
    exchange: "BSE", symbol: pick(it, "short_name", "Short_Name").toUpperCase(), name: pick(it, "long_name", "Long_Name"), isin: "", bseCode: code,
    purpose, exDate,
    recordDate: parseExchangeDate(pick(it, "RD_Date", "BCRD_FROM", "Record_Date")),
    extra: pick(it, "payment_date") ? `Pay ${pick(it, "payment_date")}` : "",
  };
}
export async function fetchActions(relay, from, to, log) {
  const res = [];
  try {
    const d = await relay.json(ENDPOINTS.nseActions(from, to));
    const arr = Array.isArray(d) ? d : d?.data || [];
    res.push(...arr.map(normNseAction).filter((a) => a.exDate));
    log?.(`NSE corporate actions: ${arr.length}`);
  } catch (e) { log?.("NSE corporate actions failed: " + e.message, "warn"); }
  try {
    const d = await relay.json(ENDPOINTS.bseActions(from, to));
    const arr = Array.isArray(d) ? d : d?.Table || [];
    res.push(...arr.map(normBseAction).filter((a) => a.exDate));
    log?.(`BSE corporate actions: ${arr.length}`);
  } catch (e) { log?.("BSE corporate actions failed: " + e.message, "warn"); }
  return res;
}

// ---------- Script master (ISIN ↔ NSE symbol ↔ BSE code ↔ sector) ----------
export async function fetchScripMaster(relay, log) {
  const byIsin = new Map();
  const rec = (isin) => {
    if (!byIsin.has(isin)) byIsin.set(isin, { key: isin, isin, nse: "", bse: "", name: "", sector: "", bseSector: "" });
    return byIsin.get(isin);
  };
  try {
    const d = await relay.json(ENDPOINTS.bseScrips, { timeout: 90000 });
    const arr = Array.isArray(d) ? d : d?.Table || [];
    for (const it of arr) {
      const isin = pick(it, "ISIN_NUMBER").toUpperCase();
      if (!isin) continue;
      const r = rec(isin);
      r.bse = pick(it, "SCRIP_CD");
      r.name = r.name || pick(it, "Issuer_Name", "Scrip_Name");
      r.bseSymbol = pick(it, "scrip_id").toUpperCase();
      r.bseSector = pick(it, "INDUSTRY");
    }
    log?.(`BSE script list: ${arr.length}`);
  } catch (e) { log?.("BSE script list failed: " + e.message, "warn"); }
  try {
    const rows = parseCSV(await relay.text(ENDPOINTS.nseEquityList, { timeout: 90000 }));
    for (const it of rows) {
      const isin = (it[" ISIN NUMBER"] || it["ISIN NUMBER"] || "").trim().toUpperCase();
      if (!isin) continue;
      const r = rec(isin);
      r.nse = (it.SYMBOL || "").toUpperCase();
      r.name = it["NAME OF COMPANY"] || r.name;
    }
    log?.(`NSE equity list: ${rows.length}`);
  } catch (e) { log?.("NSE equity list failed: " + e.message, "warn"); }
  for (const url of ENDPOINTS.nseSectorLists) {
    try {
      const rows = parseCSV(await relay.text(url, { timeout: 60000 }));
      let n = 0;
      for (const it of rows) {
        const isin = (it["ISIN Code"] || "").toUpperCase();
        if (!isin || !it.Industry) continue;
        const r = rec(isin);
        r.sector = it.Industry;
        r.nse = r.nse || (it.Symbol || "").toUpperCase();
        r.name = r.name || it["Company Name"];
        n++;
      }
      log?.(`NSE sector list: ${n} companies with sector`);
      if (n) break;
    } catch (e) { log?.("NSE sector list failed: " + e.message, "warn"); }
  }
  for (const r of byIsin.values()) {
    if (!r.sector) r.sector = r.bseSector || "";
    if (!r.nse && r.bseSymbol) r.nseGuess = r.bseSymbol;
  }
  return [...byIsin.values()];
}

export function defaultFrom(now) {
  return startOfDayIST(now);
}
