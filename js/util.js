// Time helpers. All exchange times are IST (UTC+05:30); we store epoch ms.
export const IST_OFFSET = 330 * 60 * 1000;
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const MON_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function istToMs(y, m, d, H = 0, M = 0, S = 0) {
  return Date.UTC(y, m, d, H, M, S) - IST_OFFSET;
}
export function istParts(ms) {
  const t = new Date(ms + IST_OFFSET);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate(), H: t.getUTCHours(), M: t.getUTCMinutes(), S: t.getUTCSeconds() };
}
const p2 = (n) => String(n).padStart(2, "0");

export function fmtIST(ms, withSec = false) {
  if (ms == null || isNaN(ms)) return "—";
  const p = istParts(ms);
  return `${p2(p.d)} ${MON_NAMES[p.m]} ${p.y}, ${p2(p.H)}:${p2(p.M)}${withSec ? ":" + p2(p.S) : ""}`;
}
export function fmtDateIST(ms) {
  if (ms == null || isNaN(ms)) return "—";
  const p = istParts(ms);
  return `${p2(p.d)} ${MON_NAMES[p.m]} ${p.y}`;
}
// <input type="datetime-local"> values are treated as IST
export function toInputValue(ms) {
  if (ms == null || isNaN(ms)) return "";
  const p = istParts(ms);
  return `${p.y}-${p2(p.m + 1)}-${p2(p.d)}T${p2(p.H)}:${p2(p.M)}`;
}
export function fromInputValue(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(v || "");
  if (!m) return null;
  return istToMs(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}
export function startOfDayIST(ms) {
  const p = istParts(ms);
  return istToMs(p.y, p.m, p.d);
}
export const nseDate = (ms) => { const p = istParts(ms); return `${p2(p.d)}-${p2(p.m + 1)}-${p.y}`; };
export const bseDate = (ms) => { const p = istParts(ms); return `${p.y}${p2(p.m + 1)}${p2(p.d)}`; };

// Parses the many date formats the exchanges use. Returns epoch ms (IST) or null.
//  "08-Dec-2026 17:45:12", "08-Dec-2026", "08 Dec 2026", "2026-12-08T17:45:12.13",
//  "2026-12-08 17:45:12", "08/12/2026", "20261208"
export function parseExchangeDate(s) {
  if (s == null) return null;
  s = String(s).trim();
  if (!s || s === "-") return null;
  let m;
  if ((m = /^(\d{1,2})[-\s\/]([A-Za-z]{3,4})[A-Za-z]*[-\s\/,]+(\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s))) {
    const mon = MON[m[2].toLowerCase()];
    if (mon == null) return null;
    return istToMs(+m[3], mon, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }
  if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s))) {
    return istToMs(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }
  if ((m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s))) {
    return istToMs(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }
  if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) return istToMs(+m[1], +m[2] - 1, +m[3]);
  const t = Date.parse(s); // RFC dates (RSS pubDate) carry their own zone
  return isNaN(t) ? null : t;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

export function normName(s) {
  return String(s || "")
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/\b(LIMITED|LTD|PVT|PRIVATE|THE|CO|COMPANY|CORPORATION|CORP|INC|INDIA)\b\.?/g, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

export function cleanText(t) {
  return String(t || "")
    .replace(/\u0000/g, "")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}

export function parseCSV(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).filter((r) => r.some((x) => x.trim())).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
}
