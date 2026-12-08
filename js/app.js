import * as db from "./db.js";
import { fmtIST, fmtDateIST, toInputValue, fromInputValue, startOfDayIST, istParts, esc, normName, debounce } from "./util.js";
import { Relay, fetchAnnouncements, fetchActions, fetchStockList, fetchDay } from "./sources.js";
import { CATEGORIES, CAT_BY_ID, classify } from "./classify.js";

const $ = (id) => document.getElementById(id);
const DAY = 86400000;
const PAGE = 50;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ---------------- settings & state ----------------
const DEFAULTS = { relay: "", key: "", overlap: 10, actionsOnFetch: true };
let settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem("fd.settings") || "{}") };
const saveSettings = () => localStorage.setItem("fd.settings", JSON.stringify(settings));
const relay = () => new Relay(settings.relay, settings.key);

const FDEF = { q: "", range: "today", from: null, to: null, category: "", sector: "", groupBy: "date", watchOnly: false };
let f = { ...FDEF, ...JSON.parse(localStorage.getItem("fd.filters2") || "{}") };
const saveF = () => localStorage.setItem("fd.filters2", JSON.stringify(f));

let act = { when: "upcoming", p: "" };
let busy = false;
let periodRun = null; // { stop: bool } while fetching a past period
let shown = PAGE;
let results = [];
let watch = new Set();
const stocks = { bySym: new Map(), byIsin: new Map(), byName: new Map(), size: 0 };

// ---------------- small UI helpers ----------------
function log(msg, level = "") {
  const el = $("log");
  const d = document.createElement("div");
  if (level) d.className = level;
  d.textContent = `${fmtIST(Date.now(), true)}  ${msg}`;
  el.prepend(d);
  while (el.childNodes.length > 300) el.lastChild.remove();
}
let toastT;
function toast(msg, ms = 3200) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.add("hidden"), ms);
}
function setBusy(b, label) {
  busy = b;
  $("busy").classList.toggle("hidden", !b);
  $("btnFetch").classList.toggle("busy", b);
  $("btnFetch").disabled = b;
  $("btnActions").disabled = b;
  $("btnStocks").disabled = b;
  if (b && label) $("sub").textContent = label;
}
function timeAgo(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 6 * 3600) return `${Math.floor(s / 3600)} hr ago`;
  return null;
}
function hhmm(ms) { const p = istParts(ms); return `${String(p.H).padStart(2, "0")}:${String(p.M).padStart(2, "0")}`; }
function dayLabel(ms) {
  const today = startOfDayIST(Date.now());
  const d = startOfDayIST(ms);
  const p = istParts(ms);
  const w = WD[new Date(Date.UTC(p.y, p.m, p.d)).getUTCDay()];
  const base = `${w}, ${p.d} ${MON[p.m]}`;
  if (d === today) return `Today · ${base}`;
  if (d === today - DAY) return `Yesterday · ${base}`;
  return `${base} ${p.y}`;
}

// ---------------- stock list ----------------
async function loadStocks() {
  const all = await db.getAll("scrips");
  stocks.bySym.clear(); stocks.byIsin.clear(); stocks.byName.clear();
  for (const r of all) {
    if (!r.symbol) continue;
    stocks.bySym.set(r.symbol, r);
    if (r.isin) stocks.byIsin.set(r.isin, r);
    const nn = normName(r.name);
    if (nn && !stocks.byName.has(nn)) stocks.byName.set(nn, r);
  }
  stocks.size = stocks.bySym.size;
  const at = await db.getMeta("stocksAt");
  $("stocksInfo").textContent = stocks.size ? `✓ ${stocks.size.toLocaleString()} companies · updated ${fmtIST(at)}` : "Not downloaded yet — sectors will be missing.";
  $("stockList").innerHTML = all.filter((r) => r.symbol).map((r) => `<option value="${esc(r.symbol)}">${esc(r.name)}</option>`).join("");
}

function enrich(a) {
  const r = (a.symbol && stocks.bySym.get(a.symbol)) || (a.isin && stocks.byIsin.get(a.isin)) || (a.name && stocks.byName.get(normName(a.name))) || null;
  if (r) {
    a.symbol = a.symbol || r.symbol;
    a.name = a.name || r.name;
    a.isin = a.isin || r.isin;
    a.sector = r.sector || a.sectorRaw || "";
  } else a.sector = a.sectorRaw || "";
  return a;
}

// ---------------- watchlist ----------------
async function loadWatch() {
  watch = new Set((await db.getMeta("watch", [])) || []);
  $("sWatch").value = [...watch].join(", ");
}
async function saveWatch() {
  await db.setMeta("watch", [...watch]);
  $("sWatch").value = [...watch].join(", ");
}

// ---------------- header line ----------------
async function refreshSub() {
  const wm = await db.getMeta("wm_NSE");
  const last = await db.getMeta("lastFetch");
  const n = await db.getMeta("lastNew", 0);
  $("sub").textContent = last ? `Fetched ${timeAgo(last) || fmtIST(last)} · ${n} new` : "Tap Fetch to get the latest";
  $("sWm").value = toInputValue(wm);
}

// ---------------- FETCH ----------------
async function doFetch() {
  if (busy) return;
  if (!settings.relay) { showView("settings"); toast("First add your relay URL"); return; }
  const fileOk = await ensureFilePermission();
  setBusy(true, "Fetching from NSE…");
  const now = Date.now();
  let added = 0;
  try {
    const wm = (await db.getMeta("wm_NSE")) ?? startOfDayIST(now);
    const cutoff = wm - settings.overlap * 60000;
    log(`Fetching filings after ${fmtIST(cutoff)}`);
    const { items, via } = await fetchAnnouncements(relay(), cutoff, now, log);
    const fresh = new Map();
    for (const a of items) if (a.ts > cutoff && a.ts <= now + 3600000) fresh.set(a.id, a);
    const existing = await db.existingKeys("ann", [...fresh.keys()]);
    const save = [];
    for (const a of fresh.values()) {
      if (existing.has(a.id)) continue;
      enrich(a);
      Object.assign(a, classify(a), { exchange: "NSE", fetchedAt: now });
      save.push(a);
    }
    await db.putMany("ann", save);
    added = save.length;
    const maxTs = items.reduce((m, a) => Math.max(m, a.ts || 0), 0);
    if (maxTs > wm) await db.setMeta("wm_NSE", Math.min(maxTs, now));
    if (via === "rss" && items.length && Math.min(...items.map((a) => a.ts)) > cutoff + 60000) {
      log("Note: the RSS feed only keeps the most recent filings — fetch more often to avoid gaps.", "warn");
    }
    await db.setMeta("lastFetch", now);
    await db.setMeta("lastNew", added);
    log(`${added} new filing(s) saved`);
    toast(added ? `${added} new filing${added > 1 ? "s" : ""}` : "No new filings");
    if (settings.actionsOnFetch) await refreshActions(true);
  } catch (e) {
    log("Fetch failed: " + e.message, "err");
    toast("Fetch failed: " + e.message, 5000);
  } finally {
    setBusy(false);
    await refreshSub();
    await render();
  }
  if (fileOk) await autosave();
}

// ---------------- FETCH A PAST PERIOD ----------------
function dateOnlyToMs(v, endOfDay) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || "");
  if (!m) return null;
  const ms = fromInputValue(`${v}T00:00`);
  return endOfDay ? ms + DAY - 1000 : ms;
}

async function fetchPeriod(from, to, statusEl, btn) {
  if (periodRun) { periodRun.stop = true; return; } // second tap = stop
  if (busy) { toast("Please wait for the current fetch to finish"); return; }
  if (!settings.relay) { showView("settings"); toast("First add your relay URL"); return; }
  const now = Date.now();
  if (from == null) { toast("Choose a From date"); return; }
  to = Math.min(to ?? now, now);
  if (from > to) { toast("From must be before To"); return; }
  const days = [];
  for (let d = startOfDayIST(from); d <= to; d += DAY) days.push(d);
  if (days.length > 366) { toast("Please choose up to one year at a time"); return; }

  const run = (periodRun = { stop: false });
  const label = btn.textContent;
  btn.textContent = "■ Stop";
  btn.classList.add("stop");
  setBusy(true, "Getting older filings…");
  $("btnGetRange").disabled = $("btnHistory").disabled = false;
  let added = 0, got = 0, done = 0, errMsg = "";
  const say = (t) => { statusEl.textContent = t; $("sub").textContent = t; };
  try {
    for (const day of days) {
      if (run.stop) break;
      say(`Day ${done + 1} of ${days.length} · ${fmtDateIST(day)} · ${added} new so far`);
      const items = (await fetchDay(relay(), day)).filter((a) => a.ts >= from && a.ts <= to);
      got += items.length;
      const existing = await db.existingKeys("ann", items.map((a) => a.id));
      const save = [];
      const seenIds = new Set();
      for (const a of items) {
        if (existing.has(a.id) || seenIds.has(a.id)) continue;
        seenIds.add(a.id);
        enrich(a);
        Object.assign(a, classify(a), { exchange: "NSE", fetchedAt: now });
        save.push(a);
      }
      await db.putMany("ann", save);
      added += save.length;
      done++;
      if (done < days.length) await new Promise((r) => setTimeout(r, 400)); // be gentle with NSE
    }
  } catch (e) {
    errMsg = e.message;
    log("Older filings: " + e.message, "err");
  } finally {
    periodRun = null;
    btn.textContent = label;
    btn.classList.remove("stop");
    setBusy(false);
  }
  const range = `${fmtDateIST(from)} – ${fmtDateIST(to)}`;
  const msg = errMsg
    ? `${done ? `Got ${done} of ${days.length} days (${added} new). ` : ""}${errMsg}`
    : `${run.stop ? "Stopped. " : "✓ "}${range}: ${got} filings found, ${added} new saved${run.stop ? ` (${done} of ${days.length} days)` : ""}.`;
  statusEl.textContent = msg;
  toast(errMsg ? "Couldn't get older filings — see message" : `${added} older filing${added === 1 ? "" : "s"} saved`, 4500);
  log(msg);
  await refreshSub();
  // show what was fetched
  f.range = "custom"; f.from = from; f.to = to; saveF();
  await render();
  await autosave();
}

// ---------------- FEED: query ----------------
function range() {
  const now = Date.now();
  if (f.range === "today") return { from: startOfDayIST(now), to: null };
  if (f.range === "all") return { from: null, to: null };
  if (f.range === "custom") return { from: f.from, to: f.to };
  return { from: startOfDayIST(now) - (Number(f.range) - 1) * DAY, to: null };
}

function stockQuery() {
  const q = f.q.trim().toUpperCase();
  if (!q) return null;
  if (stocks.bySym.has(q)) return q;
  return seenSymbols.has(q) ? q : null;
}
let seenSymbols = new Set();

async function query() {
  const { from, to } = range();
  const sym = stockQuery();
  const words = sym ? [] : f.q.toLowerCase().split(/\s+/).filter(Boolean);
  const base = [];
  const seen = new Set();
  await db.range("ann", "ts", from ?? 0, to ?? Date.now() + DAY, (a) => {
    if (a.exchange && a.exchange !== "NSE") return;
    enrich(a);
    if (a.symbol) seen.add(a.symbol);
    if (sym && a.symbol !== sym) return;
    if (f.watchOnly && !watch.has(a.symbol)) return;
    if (words.length) {
      const hay = `${a.symbol} ${a.name} ${a.subject} ${a.detail}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return;
    }
    base.push(a);
  });
  seenSymbols = new Set([...seenSymbols, ...seen]);
  const catN = new Map(), secN = new Map();
  const out = [];
  for (const a of base) {
    const catOk = !f.category || a.category === f.category || (a.tags || []).includes(f.category);
    const sec = a.sector || "Unknown";
    const secOk = !f.sector || sec === f.sector;
    if (secOk) catN.set(a.category, (catN.get(a.category) || 0) + 1);
    if (catOk) secN.set(sec, (secN.get(sec) || 0) + 1);
    if (catOk && secOk) out.push(a);
  }
  return { out, catN, secN, totalBase: base.length, sym };
}

// ---------------- FEED: render ----------------
function typeChipsHTML(catN, total) {
  const allOn = !f.category;
  let h = `<button class="${allOn ? "on" : ""}" data-cat="">All <span class="n">${total}</span></button>`;
  const list = CATEGORIES.filter((c) => catN.get(c.id) || f.category === c.id).sort((a, b) => (catN.get(b.id) || 0) - (catN.get(a.id) || 0));
  for (const c of list) {
    h += `<button class="${f.category === c.id ? "on" : ""}" data-cat="${c.id}" style="--c:${c.color}"><span class="dot"></span>${esc(c.label)} <span class="n">${catN.get(c.id) || 0}</span></button>`;
  }
  return h;
}

function cardHTML(a, showDate) {
  const c = CAT_BY_ID[a.category] || CAT_BY_ID.others;
  const extra = (a.tags || []).filter((t) => t !== a.category).map((t) => CAT_BY_ID[t]).filter(Boolean).slice(0, 1);
  const ago = timeAgo(a.ts);
  const when = showDate ? `${fmtDateIST(a.ts).slice(0, 6)}, ${hhmm(a.ts)}` : ago && f.groupBy === "date" ? `${hhmm(a.ts)} · ${ago}` : hhmm(a.ts);
  const sym = a.symbol || "";
  const starred = sym && watch.has(sym);
  const det = a.detail && a.detail.toLowerCase() !== (a.subject || "").toLowerCase() ? a.detail : "";
  return `<article class="f" style="--c:${c.color}" data-id="${esc(a.id)}">
    <div class="r1">
      <button class="type" data-cat="${c.id}">${esc(c.label)}</button>
      ${extra.map((t) => `<button class="type alt" style="--c:${t.color}" data-cat="${t.id}">${esc(t.label)}</button>`).join("")}
      <span class="time">${when}</span>
    </div>
    <div class="r2">
      <button class="sym" data-sym="${esc(sym)}">${esc(sym || a.name || "—")}</button>
      ${sym ? `<button class="star ${starred ? "on" : ""}" data-star="${esc(sym)}" aria-label="Watchlist">${starred ? "★" : "☆"}</button>` : ""}
    </div>
    <div class="co">${esc(sym ? a.name : "")}${a.sector ? `<span class="sec">${sym && a.name ? " · " : ""}${esc(a.sector)}</span>` : ""}</div>
    <p class="subj">${esc(a.subject || "Announcement")}</p>
    ${det ? `<p class="det">${esc(det)}</p>` : ""}
    <div class="btns">
      ${a.pdfUrl ? `<a class="pdf" href="${esc(a.pdfUrl)}" target="_blank" rel="noopener">📄 Open PDF</a>` : `<span class="pdf none">No attachment</span>`}
      <button class="share" data-share="${esc(a.id)}">Share</button>
    </div>
  </article>`;
}

function groupKey(a) {
  if (f.groupBy === "category") return (CAT_BY_ID[a.category] || CAT_BY_ID.others).label;
  if (f.groupBy === "sector") return a.sector || "Unknown sector";
  if (f.groupBy === "stock") return a.symbol ? `${a.symbol} · ${a.name}` : a.name || "Unknown";
  return dayLabel(a.ts);
}

function renderList() {
  const list = $("list");
  if (!results.length) {
    const any = f.q || f.category || f.sector || f.watchOnly;
    list.innerHTML = `<div class="empty"><b>${any ? "Nothing matches" : "No filings here yet"}</b>${
      !settings.relay ? "Go to Settings and add your relay URL, then tap Fetch." : any ? "Try clearing the search or picking “All”." : "Tap Fetch, or choose a longer time range."}</div>`;
    $("btnMore").classList.add("hidden");
    return;
  }
  let rows = results;
  const counts = new Map();
  for (const a of rows) { const k = groupKey(a); counts.set(k, (counts.get(k) || 0) + 1); }
  if (f.groupBy !== "date") {
    const rank = new Map([...counts.entries()].sort((x, y) => y[1] - x[1]).map(([k], i) => [k, i]));
    rows = [...rows].sort((x, y) => rank.get(groupKey(x)) - rank.get(groupKey(y)) || y.ts - x.ts);
  }
  let html = "", cur = null;
  for (const a of rows.slice(0, shown)) {
    const k = groupKey(a);
    if (k !== cur) { cur = k; html += `<div class="gh"><b>${esc(k)}</b><span>${counts.get(k)}</span></div>`; }
    html += cardHTML(a, f.groupBy !== "date");
  }
  list.innerHTML = html;
  const left = rows.length - shown;
  $("btnMore").classList.toggle("hidden", left <= 0);
  $("btnMore").textContent = `Show ${Math.min(left, PAGE)} more (${left} left)`;
}

let seq = 0;
async function render(keep = false) {
  const my = ++seq;
  if (!keep) shown = PAGE;
  const { out, catN, secN, totalBase, sym } = await query();
  if (my !== seq) return;
  results = out;

  // time chips
  document.querySelectorAll("#timeChips button").forEach((b) => b.classList.toggle("on", b.dataset.range === f.range));
  $("customRange").classList.toggle("hidden", f.range !== "custom");
  if (f.range === "custom") { $("fFrom").value = toInputValue(f.from); $("fTo").value = toInputValue(f.to); }

  // type chips (counts = distribution)
  let catTotal = 0; for (const n of catN.values()) catTotal += n;
  $("typeChips").innerHTML = typeChipsHTML(catN, catTotal);

  // sector picker with counts
  const secs = [...secN.entries()].sort((a, b) => b[1] - a[1]);
  if (f.sector && !secN.has(f.sector)) secs.unshift([f.sector, 0]);
  $("fSector").innerHTML = `<option value="">All sectors</option>` + secs.map(([s, n]) => `<option value="${esc(s)}">${esc(s)} (${n})</option>`).join("");
  $("fSector").value = f.sector;
  $("fGroupBy").value = f.groupBy;
  $("btnWatch").classList.toggle("on", f.watchOnly);
  $("q").value = f.q;
  $("qClear").classList.toggle("hidden", !f.q);

  // summary
  const stocksN = new Set(out.map((a) => a.symbol || a.name)).size;
  let s = `<span>${out.length.toLocaleString()} filing${out.length === 1 ? "" : "s"} · ${stocksN} stock${stocksN === 1 ? "" : "s"}</span>`;
  if (sym) s = `<span class="pill">${esc(sym)} <button data-clear="q">✕</button></span>` + s;
  if (f.sector) s += `<span class="pill">${esc(f.sector)} <button data-clear="sector">✕</button></span>`;
  $("summary").innerHTML = s;
  renderList();
}

// ---------------- corporate actions ----------------
async function refreshActions(quiet) {
  if (!settings.relay) { if (!quiet) toast("First add your relay URL"); return; }
  if (!quiet) setBusy(true, "Fetching corporate actions…");
  const now = Date.now();
  try {
    const items = await fetchActions(relay(), startOfDayIST(now) - 30 * DAY, startOfDayIST(now) + 120 * DAY);
    for (const a of items) { enrich(a); a.fetchedAt = now; }
    await db.putMany("actions", items);
    await db.setMeta("actionsAt", now);
    await db.setMeta("actionsErr", "");
    log(`Corporate actions: ${items.length}`);
    if (!quiet) toast(`${items.length} corporate actions`);
  } catch (e) {
    await db.setMeta("actionsErr", e.message);
    log("Corporate actions failed: " + e.message, "warn");
    if (!quiet) toast("Couldn't get corporate actions: " + e.message, 5000);
  } finally {
    if (!quiet) { setBusy(false); await refreshSub(); }
    await renderActions();
  }
}

async function renderActions() {
  const all = await db.getAll("actions");
  const err = await db.getMeta("actionsErr", "");
  const at = await db.getMeta("actionsAt");
  const q = f.q.trim().toUpperCase();
  const today = startOfDayIST(Date.now());
  const pre = act.p ? new RegExp(act.p, "i") : null;
  const rows = all.filter((a) => {
    if (a.exchange && a.exchange !== "NSE") return false;
    if (pre && !pre.test(a.purpose)) return false;
    if (act.when === "upcoming" && a.exDate < today) return false;
    if (act.when === "past" && (a.exDate >= today || a.exDate < today - 30 * DAY)) return false;
    if (q && !(a.symbol === q || (q.length > 2 && ((a.symbol || "").startsWith(q) || normName(a.name).includes(normName(q)))))) return false;
    return true;
  }).sort((x, y) => (act.when === "past" ? y.exDate - x.exDate : x.exDate - y.exDate));
  document.querySelectorAll("#actChips button").forEach((b) => b.classList.toggle("on", b.dataset.when === act.when));
  document.querySelectorAll("#actPurpose button").forEach((b) => b.classList.toggle("on", b.dataset.p === act.p));
  $("actSummary").innerHTML = `<span>${rows.length} action${rows.length === 1 ? "" : "s"}${at ? " · updated " + (timeAgo(at) || fmtIST(at)) : ""}</span>${q ? `<span class="pill">${esc(q)} <button data-clear="q">✕</button></span>` : ""}`;
  const banner = err ? `<div class="banner">Last refresh failed: ${esc(err)}. NSE often blocks cloud relays for this data — the local relay on your laptop usually works.</div>` : "";
  if (!rows.length) { $("actList").innerHTML = banner + `<div class="empty"><b>No corporate actions</b>Tap Refresh to load ex-dates.</div>`; return; }
  $("actList").innerHTML = banner + rows.slice(0, 800).map((a) => {
    const p = istParts(a.exDate);
    const soon = a.exDate >= today && a.exDate < today + 7 * DAY;
    return `<div class="ac">
      <div class="d ${soon ? "soon" : ""}"><b>${p.d}</b><span>${MON[p.m]}</span></div>
      <div><div class="s">${esc(a.symbol)}</div><div class="n">${esc(a.name)}${a.sector ? " · " + esc(a.sector) : ""}</div>
      <div class="p">${esc(a.purpose)}</div>
      <div class="rd">Ex-date ${fmtDateIST(a.exDate)}${a.recordDate ? " · Record " + fmtDateIST(a.recordDate) : ""}</div></div></div>`;
  }).join("");
}

// ---------------- backup / file ----------------
async function exportData() {
  const meta = (await db.getAll("meta")).filter((m) => m.k !== "fileHandle");
  return { app: "filings-desk", version: 2, exportedAt: Date.now(), ann: await db.getAll("ann"), actions: await db.getAll("actions"), scrips: await db.getAll("scrips"), meta };
}
async function downloadBackup() {
  const data = await exportData();
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  const d = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const el = Object.assign(document.createElement("a"), { href: url, download: `nse-filings-${d}.json` });
  document.body.appendChild(el); el.click(); el.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`Exported ${data.ann.length} filings`);
}
async function importData(file) {
  const data = JSON.parse(await file.text());
  if (data.app !== "filings-desk") throw new Error("Not a backup from this app");
  const ann = (data.ann || []).filter((a) => !a.exchange || a.exchange === "NSE");
  for (let i = 0; i < ann.length; i += 2000) await db.putMany("ann", ann.slice(i, i + 2000));
  await db.putMany("actions", (data.actions || []).filter((a) => !a.exchange || a.exchange === "NSE"));
  const sc = (data.scrips || []).filter((r) => r.symbol);
  for (let i = 0; i < sc.length; i += 2000) await db.putMany("scrips", sc.slice(i, i + 2000));
  for (const m of data.meta || []) {
    if (m.k === "wm_NSE") { const cur = await db.getMeta("wm_NSE"); if (!cur || m.v > cur) await db.setMeta("wm_NSE", m.v); }
    else if (["watch", "stocksAt", "actionsAt"].includes(m.k)) await db.put("meta", m);
  }
  toast(`Imported ${ann.length} filings`);
  await reloadAll();
}
async function ensureFilePermission() {
  const h = await db.getMeta("fileHandle");
  if (!h || !h.queryPermission) return false;
  try {
    if ((await h.queryPermission({ mode: "readwrite" })) === "granted") return true;
    return (await h.requestPermission({ mode: "readwrite" })) === "granted";
  } catch { return false; }
}
async function autosave() {
  const h = await db.getMeta("fileHandle");
  if (!h || !h.createWritable) return;
  try {
    if ((await h.queryPermission({ mode: "readwrite" })) !== "granted") return;
    const w = await h.createWritable();
    await w.write(JSON.stringify(await exportData()));
    await w.close();
    await db.setMeta("fileSavedAt", Date.now());
    showFileInfo();
  } catch (e) { log("Auto-save failed: " + e.message, "warn"); }
}
async function linkFile() {
  if (!window.showSaveFilePicker) { toast("Not supported in this browser — use Export backup instead.", 4500); return; }
  try {
    const h = await window.showSaveFilePicker({ suggestedName: "nse-filings-data.json", types: [{ description: "NSE Filings data", accept: { "application/json": [".json"] } }] });
    await db.setMeta("fileHandle", h);
    await autosave();
    toast("Linked — the file updates after every fetch");
  } catch (e) { if (e.name !== "AbortError") toast("Could not link file: " + e.message); }
}
async function showFileInfo() {
  const h = await db.getMeta("fileHandle");
  const at = await db.getMeta("fileSavedAt");
  $("fileInfo").textContent = h ? `Auto-saving to ${h.name}${at ? " · last saved " + fmtIST(at) : ""}` : "";
}
async function renderStats() {
  const [n, acts] = await Promise.all([db.count("ann"), db.count("actions")]);
  let mb = "—";
  if (navigator.storage?.estimate) { const e = await navigator.storage.estimate(); mb = `${((e.usage || 0) / 1048576).toFixed(1)} MB`; }
  const s = (v, l) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`;
  $("stats").innerHTML = s(n.toLocaleString(), "filings") + s(acts.toLocaleString(), "corp. actions") + s(mb, "storage");
}

// ---------------- views ----------------
function showView(v) {
  for (const id of ["feed", "actions", "settings"]) $("view-" + id).classList.toggle("hidden", id !== v);
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("on", b.dataset.view === v));
  $("searchWrap").classList.toggle("hidden", v === "settings");
  localStorage.setItem("fd.view", v);
  if (v === "settings") renderStats();
  if (v === "actions") renderActions();
  window.scrollTo(0, 0);
  measureHeader();
}
function measureHeader() {
  document.documentElement.style.setProperty("--hdr-h", document.querySelector(".hdr").offsetHeight + "px");
}

// ---------------- one-time cleanup of v1 data (BSE + read-docs fields) ----------------
async function migrate() {
  if ((await db.getMeta("schema")) === 2) return;
  const all = await db.getAll("ann");
  const keep = [];
  for (const a of all) {
    if (a.exchange === "BSE") continue;
    const pdf = a.pdfUrl || "";
    const b = {
      id: "NSE:" + (pdf ? pdf.split("?")[0].split("/").pop() : a.id.replace(/^NSE:/, "")),
      ts: a.ts, symbol: a.symbol, name: a.name, isin: a.isin, subject: a.subject, detail: a.detail,
      sectorRaw: a.sectorRaw || "", pdfUrl: pdf, exchange: "NSE", fetchedAt: a.fetchedAt,
    };
    Object.assign(b, classify(b));
    keep.push(b);
  }
  await db.clear("ann");
  await db.putMany("ann", keep);
  for (const x of await db.getAll("actions")) if (x.exchange === "BSE") await db.del("actions", x.id);
  await db.clear("scrips");
  for (const k of ["wm_BSE", "masterAt", "groups"]) await db.del("meta", k);
  await db.setMeta("schema", 2);
}

async function reloadAll() {
  await loadStocks();
  await loadWatch();
  await refreshSub();
  await render();
  await renderActions();
  await renderStats();
}

// ---------------- events ----------------
function bind() {
  $("btnFetch").addEventListener("click", doFetch);
  document.querySelectorAll(".tabbar button").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));

  const onSearch = debounce(() => { render(); if (!$("view-actions").classList.contains("hidden")) renderActions(); }, 250);
  $("q").addEventListener("input", () => { f.q = $("q").value; saveF(); $("qClear").classList.toggle("hidden", !f.q); onSearch(); });
  $("qClear").addEventListener("click", () => { f.q = ""; saveF(); render(); renderActions(); });

  $("timeChips").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    f.range = b.dataset.range;
    if (f.range === "custom" && !f.from) { f.from = startOfDayIST(Date.now()) - 6 * DAY; f.to = null; }
    saveF(); render();
  });
  const onCustom = () => { f.from = fromInputValue($("fFrom").value); f.to = fromInputValue($("fTo").value); saveF(); render(); };
  $("fFrom").addEventListener("change", onCustom);
  $("btnGetRange").addEventListener("click", () => fetchPeriod(f.from, f.to, $("rangeHint"), $("btnGetRange")));
  const setHist = (daysBack) => {
    const today = startOfDayIST(Date.now());
    $("hFrom").value = toInputValue(today - (daysBack - 1) * DAY).slice(0, 10);
    $("hTo").value = toInputValue(today).slice(0, 10);
  };
  document.querySelectorAll("[data-hdays]").forEach((b) => b.addEventListener("click", () => setHist(Number(b.dataset.hdays))));
  setHist(7);
  $("btnHistory").addEventListener("click", () => {
    const from = dateOnlyToMs($("hFrom").value, false);
    const to = dateOnlyToMs($("hTo").value, true);
    fetchPeriod(from, to, $("historyStatus"), $("btnHistory"));
  });
  $("fTo").addEventListener("change", onCustom);
  $("typeChips").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    f.category = f.category === b.dataset.cat ? "" : b.dataset.cat; saveF(); render();
  });
  $("fSector").addEventListener("change", (e) => { f.sector = e.target.value; saveF(); render(); });
  $("fGroupBy").addEventListener("change", (e) => { f.groupBy = e.target.value; saveF(); render(); });
  $("btnWatch").addEventListener("click", () => {
    if (!watch.size && !f.watchOnly) { toast("Your watchlist is empty — tap ☆ on a filing to add a stock"); return; }
    f.watchOnly = !f.watchOnly; saveF(); render();
  });
  $("btnMore").addEventListener("click", () => { shown += PAGE; renderList(); });

  document.addEventListener("click", (e) => {
    const c = e.target.closest("[data-clear]");
    if (c) { f[c.dataset.clear] = ""; saveF(); render(); renderActions(); }
  });

  $("list").addEventListener("click", async (e) => {
    const t = e.target;
    const typeBtn = t.closest("[data-cat]");
    if (typeBtn) { f.category = typeBtn.dataset.cat; saveF(); await render(); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    const symBtn = t.closest(".sym");
    if (symBtn && symBtn.dataset.sym) { f.q = symBtn.dataset.sym; f.category = ""; saveF(); await render(); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    const star = t.closest("[data-star]");
    if (star) {
      const s = star.dataset.star;
      if (watch.has(s)) { watch.delete(s); toast(`${s} removed from watchlist`); } else { watch.add(s); toast(`★ ${s} added to watchlist`); }
      await saveWatch();
      document.querySelectorAll(`[data-star="${CSS.escape(s)}"]`).forEach((el) => { el.classList.toggle("on", watch.has(s)); el.textContent = watch.has(s) ? "★" : "☆"; });
      return;
    }
    const det = t.closest(".det");
    if (det) { det.classList.toggle("open"); return; }
    const sh = t.closest("[data-share]");
    if (sh) {
      const a = results.find((x) => x.id === sh.dataset.share);
      if (!a) return;
      const text = `${a.symbol || a.name}: ${a.subject}${a.detail ? " — " + a.detail : ""}\n${fmtIST(a.ts)} (NSE)`;
      try {
        if (navigator.share) await navigator.share({ title: `${a.symbol} · NSE filing`, text, url: a.pdfUrl || undefined });
        else { await navigator.clipboard.writeText(`${text}\n${a.pdfUrl || ""}`); toast("Copied to clipboard"); }
      } catch {}
    }
  });

  // actions view
  $("btnActions").addEventListener("click", () => refreshActions(false));
  $("actChips").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { act.when = b.dataset.when; renderActions(); } });
  $("actPurpose").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { act.p = b.dataset.p; renderActions(); } });

  // settings
  $("btnTest").addEventListener("click", async () => {
    settings.relay = $("sRelay").value.trim(); settings.key = $("sKey").value.trim(); saveSettings();
    const st = $("relayStatus");
    st.textContent = "Testing…";
    try {
      await relay().ping();
      st.textContent = "✓ Relay reachable · checking NSE…";
      const now = Date.now();
      const r = await fetchAnnouncements(relay(), startOfDayIST(now), now);
      st.textContent = r.via === "api" ? `✓ All good — NSE data feed works (${r.items.length} filings today)` : `✓ Works via NSE RSS feed (${r.items.length} recent filings). Full data feed is blocked for this relay — fine for daily use.`;
    } catch (e) { st.textContent = "✗ " + e.message; }
  });
  $("btnSaveFetch").addEventListener("click", async () => {
    settings.overlap = Math.max(0, Number($("sOverlap").value) || 0);
    settings.actionsOnFetch = $("sActions").checked;
    saveSettings();
    const v = fromInputValue($("sWm").value);
    if (v) await db.setMeta("wm_NSE", v); else await db.del("meta", "wm_NSE");
    await refreshSub();
    toast("Saved");
  });
  $("btnStocks").addEventListener("click", async () => {
    if (busy) return;
    if (!settings.relay) { toast("First add your relay URL"); return; }
    setBusy(true, "Downloading NSE stock list…");
    try {
      const recs = await fetchStockList(relay(), log);
      if (recs.length < 100) throw new Error("Too few companies received");
      await db.clear("scrips");
      for (let i = 0; i < recs.length; i += 2000) await db.putMany("scrips", recs.slice(i, i + 2000));
      await db.setMeta("stocksAt", Date.now());
      toast(`Stock list updated: ${recs.length} companies`);
    } catch (e) { toast("Stock list failed: " + e.message, 5000); log("Stock list: " + e.message, "err"); }
    finally { setBusy(false); await reloadAll(); }
  });
  $("btnSaveWatch").addEventListener("click", async () => {
    watch = new Set($("sWatch").value.split(/[,\s]+/).map((s) => s.trim().toUpperCase()).filter(Boolean));
    await saveWatch();
    toast(`Watchlist: ${watch.size} stock(s)`);
    render();
  });
  $("btnExport").addEventListener("click", downloadBackup);
  $("importFile").addEventListener("change", async (e) => {
    const file = e.target.files[0]; e.target.value = "";
    if (file) try { await importData(file); } catch (err) { toast("Import failed: " + err.message); }
  });
  $("btnLinkFile").addEventListener("click", linkFile);
  $("btnClear").addEventListener("click", async () => {
    if (!confirm("Delete all filings, corporate actions, stock list and watchlist saved in this browser? This can't be undone.")) return;
    for (const s of ["ann", "actions", "scrips"]) await db.clear(s);
    for (const m of await db.getAll("meta")) if (m.k !== "schema") await db.del("meta", m.k);
    toast("All data deleted");
    await reloadAll();
  });
  window.addEventListener("resize", debounce(measureHeader, 200));
  // keep "x min ago" fresh
  setInterval(() => { if (!busy) refreshSub(); }, 60000);
}

// ---------------- boot ----------------
async function boot() {
  await db.openDB();
  await migrate();
  $("sRelay").value = settings.relay;
  $("sKey").value = settings.key;
  $("sOverlap").value = settings.overlap;
  $("sActions").checked = settings.actionsOnFetch;
  bind();
  await reloadAll();
  showFileInfo();
  showView(settings.relay ? localStorage.getItem("fd.view") || "feed" : "settings");
  if (!settings.relay) log("Welcome! Add your relay URL, tap Save & test, then Fetch.");
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
}
boot().catch((e) => { console.error(e); toast("Startup error: " + e.message, 10000); });
