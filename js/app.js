import * as db from "./db.js";
import {
  fmtIST, fmtDateIST, toInputValue, fromInputValue, startOfDayIST, esc, normName, debounce,
} from "./util.js";
import {
  Relay, fetchNseAnnouncements, fetchBseAnnouncements, fetchActions, fetchScripMaster, defaultFrom,
} from "./sources.js";
import { CATEGORIES, CAT_BY_ID, classify, extractEntities } from "./classify.js";
import { firstPageText, looksLikePdf, stopOcr } from "./extract.js";

const $ = (id) => document.getElementById(id);
const DAY = 86400000;
const PAGE = 60;

// ---------------- settings & state ----------------
const DEFAULT_SETTINGS = {
  relay: "", key: "", overlap: 10, maxPages: 150,
  nse: true, bse: true, autoRead: true, ocr: true, actionsOnFetch: true,
};
let settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem("fd.settings") || "{}") };
const saveSettings = () => localStorage.setItem("fd.settings", JSON.stringify(settings));
const relay = () => new Relay(settings.relay, settings.key);

const DEFAULT_FILTERS = { script: "", text: "", from: null, to: null, range: "3", exchange: "", category: "", sector: "", group: "", groupBy: "", dedup: true, readOnly: false };
let filters = { ...DEFAULT_FILTERS, ...JSON.parse(localStorage.getItem("fd.filters") || "{}") };
const saveFilters = () => localStorage.setItem("fd.filters", JSON.stringify(filters));

let busy = false;
let stopFlag = false;
let shown = PAGE;
let lastResults = [];
const master = { byIsin: new Map(), byBse: new Map(), byNse: new Map(), byName: new Map(), size: 0 };
let groups = [];

// ---------------- UI helpers ----------------
function log(msg, level = "") {
  const el = $("log");
  const line = document.createElement("div");
  if (level) line.className = level;
  line.textContent = `${fmtIST(Date.now(), true)}  ${msg}`;
  el.prepend(line);
  while (el.childNodes.length > 400) el.lastChild.remove();
  if (level === "err") console.error(msg); else console.log(msg);
}
let toastT;
function toast(msg, ms = 3500) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.add("hidden"), ms);
}
function progress(text, frac) {
  $("progress").classList.remove("hidden");
  $("progressText").textContent = text;
  $("progressBar").style.width = frac == null ? "100%" : `${Math.round(frac * 100)}%`;
}
function progressDone() { $("progress").classList.add("hidden"); }
function setBusy(b) {
  busy = b;
  for (const id of ["btnFetch", "btnProcess", "btnProcessVisible", "btnFetchActions", "btnMaster", "btnRetryFailed"]) $(id).disabled = b;
}

// ---------------- script master ----------------
async function loadMaster() {
  const all = await db.getAll("scrips");
  master.byIsin.clear(); master.byBse.clear(); master.byNse.clear(); master.byName.clear();
  for (const r of all) {
    master.byIsin.set(r.isin, r);
    if (r.bse) master.byBse.set(r.bse, r);
    if (r.nse) master.byNse.set(r.nse, r);
    else if (r.nseGuess && !master.byNse.has(r.nseGuess)) master.byNse.set(r.nseGuess, r);
    const nn = normName(r.name);
    if (nn && !master.byName.has(nn)) master.byName.set(nn, r);
  }
  master.size = all.length;
  const at = await db.getMeta("masterAt");
  $("masterInfo").textContent = all.length ? `${all.length.toLocaleString()} companies · updated ${fmtIST(at)}` : "Not downloaded yet — sectors will be limited.";
  buildScriptList(all);
}

function buildScriptList(all) {
  const dl = $("scriptList");
  const opts = [];
  for (const r of all) {
    const sym = r.nse || r.nseGuess;
    if (sym) opts.push(`<option value="${esc(sym)}">${esc(r.name)}${r.bse ? " · " + r.bse : ""}</option>`);
    else if (r.bse) opts.push(`<option value="${esc(r.bse)}">${esc(r.name)}</option>`);
  }
  dl.innerHTML = opts.join("");
}

function enrich(a) {
  let r = (a.isin && master.byIsin.get(a.isin)) || (a.bseCode && master.byBse.get(a.bseCode)) || (a.symbol && master.byNse.get(a.symbol)) || null;
  if (!r && a.ent) {
    for (const x of a.ent.isins || []) if ((r = master.byIsin.get(x))) break;
    if (!r) for (const x of a.ent.scripCodes || []) if ((r = master.byBse.get(x))) break;
    if (!r) for (const x of a.ent.symbols || []) if ((r = master.byNse.get(x))) break;
  }
  if (!r && a.name) r = master.byName.get(normName(a.name)) || null;
  if (r) {
    a.isin = a.isin || r.isin;
    a.symbol = a.symbol || r.nse || r.nseGuess || "";
    a.bseCode = a.bseCode || r.bse || "";
    a.name = a.name || r.name;
    a.sector = r.sector || a.sectorRaw || "";
  } else {
    a.sector = a.sectorRaw || "";
    if (!a.symbol && a.ent?.symbols?.length) a.symbol = a.ent.symbols[0];
    if (!a.isin && a.ent?.isins?.length === 1) a.isin = a.ent.isins[0];
  }
  a.scriptKey = a.isin || (a.symbol ? "S:" + a.symbol : a.bseCode ? "B:" + a.bseCode : "N:" + normName(a.name));
  return a;
}

// ---------------- groups ----------------
function parseGroups(txt) {
  return txt.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.indexOf(":");
    const name = (i > 0 ? l.slice(0, i) : l).trim();
    const members = new Set((i > 0 ? l.slice(i + 1) : "").split(/[,\s]+/).map((s) => s.trim().toUpperCase()).filter(Boolean));
    return { name, members };
  }).filter((g) => g.name);
}
async function loadGroups() {
  const txt = (await db.getMeta("groups", "")) || "";
  $("sGroups").value = txt;
  groups = parseGroups(txt);
  const sel = $("fGroup");
  sel.innerHTML = `<option value="">—</option>` + groups.map((g) => `<option>${esc(g.name)}</option>`).join("");
  sel.value = groups.some((g) => g.name === filters.group) ? filters.group : "";
  $("groupsInfo").textContent = groups.length ? `${groups.length} group(s)` : "";
}

// ---------------- watermarks ----------------
async function refreshWatermarkUI() {
  const n = await db.getMeta("wm_NSE");
  const b = await db.getMeta("wm_BSE");
  $("wmNSE").value = toInputValue(n);
  $("wmBSE").value = toInputValue(b);
  $("wmLine").textContent = n || b ? `Fetched to · NSE ${n ? fmtIST(n) : "—"} · BSE ${b ? fmtIST(b) : "—"}` : "Not fetched yet — tap Fetch";
}

async function refreshPending() {
  const n = await db.count("ann", "status", "pending");
  $("pendingCount").textContent = n;
  return n;
}

// ---------------- FETCH ----------------
async function doFetch() {
  if (busy) return;
  if (!settings.relay) { switchTab("data"); toast("Set your relay URL first."); return; }
  const fileOk = await ensureFilePermission();
  setBusy(true); stopFlag = false;
  const r = relay();
  const now = Date.now();
  const newIds = [];
  try {
    for (const ex of ["NSE", "BSE"]) {
      if (stopFlag) break;
      if ((ex === "NSE" && !settings.nse) || (ex === "BSE" && !settings.bse)) continue;
      const wm = (await db.getMeta("wm_" + ex)) ?? defaultFrom(now);
      const cutoff = wm - settings.overlap * 60000;
      progress(`Fetching ${ex} since ${fmtIST(wm)}…`, null);
      log(`${ex}: fetching filings after ${fmtIST(cutoff)} (watermark ${fmtIST(wm)} − ${settings.overlap} min overlap)`);
      let items = [];
      try {
        if (ex === "NSE") items = (await fetchNseAnnouncements(r, cutoff, now, log)).items;
        else items = await fetchBseAnnouncements(r, cutoff, now, cutoff, settings.maxPages, (m) => { log(m); progress(m, null); }, () => stopFlag);
      } catch (e) {
        log(`${ex} fetch failed: ${e.message}`, "err");
        toast(`${ex} fetch failed: ${e.message}`);
        continue;
      }
      const fresh = new Map();
      for (const a of items) if (a.ts > cutoff && a.ts <= now + 3600000) fresh.set(a.id, a);
      const existing = await db.existingKeys("ann", [...fresh.keys()]);
      const toSave = [];
      for (const a of fresh.values()) {
        if (existing.has(a.id)) continue;
        enrich(a);
        Object.assign(a, classify(a));
        a.fetchedAt = now;
        toSave.push(a);
      }
      await db.putMany("ann", toSave);
      newIds.push(...toSave.map((a) => a.id));
      const maxTs = items.reduce((m, a) => Math.max(m, a.ts || 0), 0);
      if (maxTs > wm) await db.setMeta("wm_" + ex, Math.min(maxTs, now));
      log(`${ex}: ${toSave.length} new, ${fresh.size - toSave.length} already stored`);
    }
    if (settings.actionsOnFetch && !stopFlag) await refreshActions(true);
    await db.setMeta("lastFetch", now);
    toast(`${newIds.length} new announcement(s)`);
  } finally {
    progressDone();
    setBusy(false);
    await refreshWatermarkUI();
    await refreshPending();
    await renderAnn();
  }
  if (settings.autoRead && newIds.length && !stopFlag) await processDocs(newIds);
  if (fileOk) await autosave();
}

// ---------------- READ DOCUMENTS (download → page-1 text → discard PDF) ----------------
async function processDocs(ids, { includeFailed = false } = {}) {
  if (busy) return;
  if (!settings.relay) { switchTab("data"); toast("Set your relay URL first."); return; }
  let list;
  if (ids) list = (await db.getMany("ann", ids)).filter(Boolean);
  else list = await db.getByIndex("ann", "status", "pending");
  if (includeFailed) list = list.concat(await db.getByIndex("ann", "status", "failed"));
  list = list.filter((a) => a.status === "pending" || (includeFailed && a.status === "failed"));
  if (!list.length) { toast("No documents waiting to be read."); return; }
  list.sort((x, y) => y.ts - x.ts);

  setBusy(true); stopFlag = false;
  const r = relay();
  let doneN = 0, ok = 0, ocrN = 0, fail = 0;
  const total = list.length;
  const rerender = debounce(() => renderAnn(true), 1500);
  log(`Reading page 1 of ${total} document(s)…`);

  async function one(a) {
    let buf = null;
    try {
      try {
        buf = await r.buffer(a.pdfUrl, { timeout: 60000, retries: 1 });
        if (!looksLikePdf(buf)) throw new Error("not a PDF");
      } catch (e) {
        if (!a.pdfAlt) throw e;
        buf = await r.buffer(a.pdfAlt, { timeout: 60000, retries: 0 });
        if (!looksLikePdf(buf)) throw new Error("not a PDF");
        [a.pdfUrl, a.pdfAlt] = [a.pdfAlt, a.pdfUrl];
      }
      const res = await firstPageText(buf, { ocr: settings.ocr });
      buf = null; // PDF is discarded here — only the text is kept
      a.firstPageText = res.text;
      a.textMethod = res.method;
      a.pages = res.pages;
      a.ent = extractEntities(`${a.subject}\n${a.detail}\n${res.text}`);
      a.facts = a.ent.facts;
      enrich(a);
      Object.assign(a, classify(a));
      a.status = "done";
      a.error = "";
      a.readAt = Date.now();
      ok++;
      if (res.method === "ocr") ocrN++;
    } catch (e) {
      a.status = "failed";
      a.error = String(e.message || e).slice(0, 200);
      fail++;
      log(`Doc failed (${a.exchange} ${a.symbol || a.bseCode || a.name}): ${a.error}`, "warn");
    }
    await db.put("ann", a);
    doneN++;
    progress(`Reading documents ${doneN}/${total} · ${ok} read (${ocrN} OCR) · ${fail} failed`, doneN / total);
    rerender();
  }

  try {
    let i = 0;
    const workers = Array.from({ length: 2 }, async () => {
      while (i < list.length && !stopFlag) await one(list[i++]);
    });
    await Promise.all(workers);
  } finally {
    await stopOcr();
    progressDone();
    setBusy(false);
    log(`Docs: ${ok} read (${ocrN} by OCR), ${fail} failed${stopFlag ? " — stopped" : ""}`);
    toast(`Read ${ok} document(s)${fail ? `, ${fail} failed` : ""}`);
    await refreshPending();
    await renderAnn(true);
    await autosave();
  }
}

// ---------------- corporate actions ----------------
async function refreshActions(quiet) {
  const now = Date.now();
  const from = startOfDayIST(now) - 30 * DAY;
  const to = startOfDayIST(now) + 120 * DAY;
  if (!quiet) { if (busy) return; setBusy(true); }
  try {
    progress("Fetching corporate actions…", null);
    const items = await fetchActions(relay(), from, to, log);
    for (const a of items) {
      const r = (a.isin && master.byIsin.get(a.isin)) || (a.bseCode && master.byBse.get(a.bseCode)) || (a.symbol && master.byNse.get(a.symbol));
      if (r) { a.isin = a.isin || r.isin; a.symbol = r.nse || a.symbol; a.bseCode = a.bseCode || r.bse; a.name = a.name || r.name; a.sector = r.sector; }
      a.fetchedAt = now;
    }
    await db.putMany("actions", items);
    await db.setMeta("actionsAt", now);
    if (!quiet) toast(`${items.length} corporate actions updated`);
  } catch (e) {
    log("Corporate actions failed: " + e.message, "err");
  } finally {
    if (!quiet) { progressDone(); setBusy(false); }
    await renderActions();
  }
}

async function renderActions() {
  const at = await db.getMeta("actionsAt");
  $("actionsInfo").textContent = at ? `Last refreshed ${fmtIST(at)}` : "Not fetched yet";
  const all = await db.getAll("actions");
  const q = $("aScript").value.trim().toUpperCase();
  const purpose = $("aPurpose").value;
  const ex = $("aExchange").value;
  const when = $("aWhen").value;
  const today = startOfDayIST(Date.now());
  const pre = purpose ? new RegExp(purpose, "i") : null;
  const rows = all.filter((a) => {
    if (ex && a.exchange !== ex) return false;
    if (pre && !pre.test(a.purpose)) return false;
    if (when === "upcoming" && a.exDate < today) return false;
    if (when === "past" && (a.exDate >= today || a.exDate < today - 30 * DAY)) return false;
    if (q && !(a.symbol === q || a.bseCode === q || a.isin === q || (q.length > 2 && ((a.symbol || "").includes(q) || normName(a.name).includes(normName(q)))))) return false;
    return true;
  }).sort((x, y) => (when === "past" ? y.exDate - x.exDate : x.exDate - y.exDate));
  $("actCount").textContent = `${rows.length} corporate action(s)`;
  if (!rows.length) { $("actList").innerHTML = `<div class="empty">No corporate actions match. Tap “Refresh corporate actions”.</div>`; return; }
  $("actList").innerHTML = `<table><thead><tr><th>Ex-date</th><th>Script</th><th>Purpose</th><th>Record date</th><th>Exch.</th></tr></thead><tbody>${
    rows.slice(0, 1500).map((a) => `<tr>
      <td class="num">${fmtDateIST(a.exDate)}</td>
      <td><b>${esc(a.symbol || a.bseCode)}</b><br><span class="muted small">${esc(a.name)}${a.sector ? " · " + esc(a.sector) : ""}</span></td>
      <td>${esc(a.purpose)}${a.extra ? `<br><span class="muted small">${esc(a.extra)}</span>` : ""}</td>
      <td class="num">${a.recordDate ? fmtDateIST(a.recordDate) : "—"}</td>
      <td><span class="badge ${a.exchange}">${a.exchange}</span></td></tr>`).join("")
  }</tbody></table>`;
}

// ---------------- query & render announcements ----------------
function currentRange() {
  const now = Date.now();
  let from = filters.from, to = filters.to;
  if (filters.range === "today") { from = startOfDayIST(now); to = null; }
  else if (filters.range === "all") { from = null; to = null; }
  else if (filters.range) { from = startOfDayIST(now) - (Number(filters.range) - 1) * DAY; to = null; }
  return { from, to };
}

function scriptMatcher(qRaw) {
  const q = (qRaw || "").trim().toUpperCase();
  if (!q) return null;
  const rec = master.byNse.get(q) || master.byBse.get(q) || master.byIsin.get(q);
  if (rec) return (a) => a.isin === rec.isin || (rec.nse && a.symbol === rec.nse) || (rec.bse && a.bseCode === rec.bse);
  const nq = normName(q);
  return (a) => a.symbol === q || a.bseCode === q || a.isin === q ||
    (q.length >= 3 && ((a.symbol || "").startsWith(q) || (nq && normName(a.name).includes(nq))));
}

async function queryAnn() {
  const { from, to } = currentRange();
  const sm = scriptMatcher(filters.script);
  const words = filters.text.toLowerCase().split(/\s+/).filter(Boolean);
  const grp = groups.find((g) => g.name === filters.group);
  const base = [];
  await db.range("ann", "ts", from ?? 0, to ?? Date.now() + DAY, (a) => {
    enrich(a);
    if (filters.exchange && a.exchange !== filters.exchange) return;
    if (filters.readOnly && a.status !== "done") return;
    if (sm && !sm(a)) return;
    if (grp && !(grp.members.has(a.symbol) || grp.members.has(a.bseCode) || grp.members.has(a.isin))) return;
    if (words.length) {
      const hay = `${a.symbol} ${a.name} ${a.subject} ${a.detail} ${a.exCategory} ${a.firstPageText || ""}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return;
    }
    base.push(a);
  });
  // De-duplicate filings made on both exchanges (same company, same type, within ~20 min)
  let set = base;
  if (filters.dedup) {
    const buckets = new Map();
    for (const a of base) {
      a.twin = null;
      const k = `${a.scriptKey}|${a.category}|${Math.round(a.ts / (20 * 60000))}`;
      const prev = buckets.get(k);
      if (!prev) buckets.set(k, a);
      else if (prev.exchange !== a.exchange) {
        const keep = prev.exchange === "NSE" ? prev : a;
        const drop = keep === prev ? a : prev;
        keep.twin = drop;
        drop.hidden = true;
        buckets.set(k, keep);
      }
    }
    set = base.filter((a) => !a.hidden);
    base.forEach((a) => delete a.hidden);
  } else base.forEach((a) => (a.twin = null));

  const catDist = new Map(), secDist = new Map();
  const results = [];
  for (const a of set) {
    const catOk = !filters.category || a.category === filters.category || (a.tags || []).includes(filters.category);
    const sec = a.sector || "Unknown";
    const secOk = !filters.sector || sec === filters.sector;
    if (secOk) catDist.set(a.category, (catDist.get(a.category) || 0) + 1);
    if (catOk) secDist.set(sec, (secDist.get(sec) || 0) + 1);
    if (catOk && secOk) results.push(a);
  }
  return { results, catDist, secDist };
}

function distHTML(map, kind, active) {
  const arr = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, kind === "sector" ? 14 : 30);
  if (!arr.length) return `<div class="muted small">—</div>`;
  const max = arr[0][1];
  return arr.map(([k, n]) => {
    const c = kind === "category" ? CAT_BY_ID[k] : null;
    const label = c ? c.label : k;
    const color = c ? c.color : "#0f766e";
    return `<div class="drow ${active === k ? "active" : ""}" data-kind="${kind}" data-key="${esc(k)}">
      <span class="lbl" title="${esc(label)}">${esc(label)}</span>
      <span class="track"><span class="fill" style="display:block;width:${(n / max) * 100}%;background:${color}"></span></span>
      <span class="num">${n}</span></div>`;
  }).join("");
}

function statusChip(a) {
  if (a.status === "done") return a.textMethod === "ocr" ? `<span class="st ocr">OCR text</span>` : `<span class="st">text</span>`;
  if (a.status === "pending") return `<span class="st">doc not read</span>`;
  if (a.status === "failed") return `<span class="st failed" title="${esc(a.error)}">read failed</span>`;
  if (a.status === "nopdf") return `<span class="st">no attachment</span>`;
  return "";
}

function cardHTML(a) {
  const c = CAT_BY_ID[a.category] || CAT_BY_ID.others;
  const otherTags = (a.tags || []).filter((t) => t !== a.category).map((t) => CAT_BY_ID[t]).filter(Boolean);
  const facts = a.facts || {};
  const factBits = [
    facts.dividend && `Dividend: ${facts.dividend}`,
    facts.recordDate && `Record date: ${facts.recordDate}`,
    facts.meetingDate && `Meeting: ${facts.meetingDate}`,
  ].filter(Boolean);
  const snip = a.firstPageText || a.detail || "";
  const label = a.symbol || a.bseCode || a.name || "—";
  const pdfLink = (url, ex) => url ? `<a class="dl" href="${esc(url)}" target="_blank" rel="noopener">⬇ PDF (${ex})</a>` : "";
  return `<article class="item" style="--c:${c.color}" data-id="${esc(a.id)}">
    <div class="meta">
      <span class="badge ${a.exchange}">${a.exchange}</span>${a.twin ? `<span class="badge ${a.twin.exchange}" title="Also filed on ${a.twin.exchange}">${a.twin.exchange}</span>` : ""}
      <span>${fmtIST(a.ts)}</span>
      <span class="tag" style="--c:${c.color}" data-cat="${c.id}">${esc(c.label)}</span>
      ${otherTags.map((t) => `<span class="tag" style="--c:${t.color}" data-cat="${t.id}">${esc(t.label)}</span>`).join("")}
      ${statusChip(a)}
      ${a.sector ? `<span>· ${esc(a.sector)}</span>` : ""}
    </div>
    <h4><span class="sym" data-script="${esc(a.symbol || a.bseCode)}">${esc(label)}</span>
      <span class="nm">${esc(a.name)}${a.bseCode && a.symbol ? " · BSE " + esc(a.bseCode) : ""}</span></h4>
    <div class="subj">${esc(a.subject)}</div>
    ${a.exCategory ? `<div class="muted small">${esc(a.exCategory)}</div>` : ""}
    ${factBits.length ? `<div class="facts">${factBits.map((f) => `<span class="fact">${esc(f)}</span>`).join("")}</div>` : ""}
    ${snip ? `<div class="snip">${esc(snip)}</div>` : ""}
    <div class="actions">
      ${pdfLink(a.pdfUrl, a.exchange)}
      ${a.twin ? pdfLink(a.twin.pdfUrl, a.twin.exchange) : ""}
      ${a.pdfAlt && a.exchange === "BSE" ? `<a href="${esc(a.pdfAlt)}" target="_blank" rel="noopener" title="BSE moves older files; try this if the first link fails">alt link</a>` : ""}
      ${snip ? `<button data-act="toggle">Show text</button><button data-act="copy">Copy text</button>` : ""}
      ${a.status === "pending" || a.status === "failed" ? `<button data-act="read">Read doc</button>` : ""}
    </div>
  </article>`;
}

function groupKey(a) {
  if (filters.groupBy === "category") return (CAT_BY_ID[a.category] || CAT_BY_ID.others).label;
  if (filters.groupBy === "sector") return a.sector || "Unknown";
  if (filters.groupBy === "script") return `${a.symbol || a.bseCode || "?"} — ${a.name}`;
  return "";
}

function renderList() {
  const list = $("list");
  const res = lastResults;
  $("resultCount").textContent = `${res.length.toLocaleString()} announcement(s)`;
  if (!res.length) {
    list.innerHTML = `<div class="empty">No announcements match these filters.<br>${settings.relay ? "Tap ⟳ Fetch to get new filings, or widen the date range." : "Start in Data &amp; settings → set your relay."}</div>`;
    $("btnMore").classList.add("hidden");
    return;
  }
  let rows = res;
  if (filters.groupBy) {
    const counts = new Map();
    for (const a of res) { const k = groupKey(a); counts.set(k, (counts.get(k) || 0) + 1); }
    const order = [...counts.entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k);
    const rank = new Map(order.map((k, i) => [k, i]));
    rows = [...res].sort((x, y) => rank.get(groupKey(x)) - rank.get(groupKey(y)) || y.ts - x.ts);
    let html = "", cur = null;
    for (const a of rows.slice(0, shown)) {
      const k = groupKey(a);
      if (k !== cur) { cur = k; html += `<div class="group-h">${esc(k)} <span class="cnt">${counts.get(k)}</span></div>`; }
      html += cardHTML(a);
    }
    list.innerHTML = html;
  } else {
    list.innerHTML = rows.slice(0, shown).map(cardHTML).join("");
  }
  $("btnMore").classList.toggle("hidden", rows.length <= shown);
  $("btnMore").textContent = `Show more (${(rows.length - shown).toLocaleString()} left)`;
}

let renderSeq = 0;
async function renderAnn(keepShown = false) {
  const seq = ++renderSeq;
  if (!keepShown) shown = PAGE;
  const { results, catDist, secDist } = await queryAnn();
  if (seq !== renderSeq) return;
  lastResults = results;
  $("distCat").innerHTML = distHTML(catDist, "category", filters.category);
  $("distSector").innerHTML = distHTML(secDist, "sector", filters.sector);
  // sector dropdown from what's in the data + master
  const secs = new Set([...secDist.keys()]);
  if (filters.sector) secs.add(filters.sector);
  const sel = $("fSector");
  sel.innerHTML = `<option value="">All sectors</option>` + [...secs].sort().map((s) => `<option>${esc(s)}</option>`).join("");
  sel.value = filters.sector;
  renderList();
}

// ---------------- filters UI ----------------
function filtersToUI() {
  $("fScript").value = filters.script;
  $("fText").value = filters.text;
  const { from, to } = currentRange();
  $("fFrom").value = toInputValue(from);
  $("fTo").value = toInputValue(to);
  $("fExchange").value = filters.exchange;
  $("fCategory").value = filters.category;
  $("fGroupBy").value = filters.groupBy;
  $("fDedup").checked = filters.dedup;
  $("fReadOnly").checked = filters.readOnly;
  document.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("active", b.dataset.range === filters.range));
}
function onFilterChange() {
  saveFilters();
  filtersToUI();
  renderAnn();
}
const onFilterChangeSoon = debounce(onFilterChange, 300);

function bindFilters() {
  $("fCategory").innerHTML = `<option value="">All types</option>` + CATEGORIES.map((c) => `<option value="${c.id}">${esc(c.label)}</option>`).join("");
  $("fScript").addEventListener("input", () => { filters.script = $("fScript").value; onFilterChangeSoon(); });
  $("fText").addEventListener("input", () => { filters.text = $("fText").value; onFilterChangeSoon(); });
  $("fFrom").addEventListener("change", () => { filters.from = fromInputValue($("fFrom").value); filters.to = fromInputValue($("fTo").value); filters.range = ""; onFilterChange(); });
  $("fTo").addEventListener("change", () => { filters.from = fromInputValue($("fFrom").value); filters.to = fromInputValue($("fTo").value); filters.range = ""; onFilterChange(); });
  document.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => { filters.range = b.dataset.range; onFilterChange(); }));
  $("fExchange").addEventListener("change", (e) => { filters.exchange = e.target.value; onFilterChange(); });
  $("fCategory").addEventListener("change", (e) => { filters.category = e.target.value; onFilterChange(); });
  $("fSector").addEventListener("change", (e) => { filters.sector = e.target.value; onFilterChange(); });
  $("fGroup").addEventListener("change", (e) => { filters.group = e.target.value; onFilterChange(); });
  $("fGroupBy").addEventListener("change", (e) => { filters.groupBy = e.target.value; saveFilters(); renderList(); });
  $("fDedup").addEventListener("change", (e) => { filters.dedup = e.target.checked; onFilterChange(); });
  $("fReadOnly").addEventListener("change", (e) => { filters.readOnly = e.target.checked; onFilterChange(); });
  $("btnReset").addEventListener("click", () => { filters = { ...DEFAULT_FILTERS }; $("fGroup").value = ""; onFilterChange(); });
  $("btnMore").addEventListener("click", () => { shown += PAGE; renderList(); });
  const af = $("annFilters");
  af.classList.add("collapsed");
  $("btnMoreFilters").addEventListener("click", () => {
    af.classList.toggle("collapsed");
    $("btnMoreFilters").textContent = af.classList.contains("collapsed") ? "More filters ▾" : "Fewer filters ▴";
  });

  $("dist").addEventListener("click", (e) => {
    const row = e.target.closest(".drow");
    if (!row) return;
    const k = row.dataset.kind, key = row.dataset.key;
    if (k === "category") filters.category = filters.category === key ? "" : key;
    else filters.sector = filters.sector === key ? "" : key;
    onFilterChange();
  });

  $("list").addEventListener("click", async (e) => {
    const sym = e.target.closest(".sym");
    if (sym && sym.dataset.script) { filters.script = sym.dataset.script; onFilterChange(); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    const tag = e.target.closest(".tag");
    if (tag) { filters.category = tag.dataset.cat; onFilterChange(); return; }
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const card = btn.closest(".item");
    const a = lastResults.find((x) => x.id === card.dataset.id);
    if (!a) return;
    if (btn.dataset.act === "toggle") {
      card.classList.toggle("open");
      btn.textContent = card.classList.contains("open") ? "Hide text" : "Show text";
    } else if (btn.dataset.act === "copy") {
      try { await navigator.clipboard.writeText(`${a.symbol || a.bseCode} | ${a.name}\n${a.subject}\n${fmtIST(a.ts)} ${a.exchange}\n${a.pdfUrl}\n\n${a.firstPageText || a.detail || ""}`); toast("Copied"); }
      catch { toast("Copy not allowed by this browser"); }
    } else if (btn.dataset.act === "read") {
      await processDocs([a.id], { includeFailed: true });
    }
  });
}

// ---------------- data: export / import / file ----------------
async function exportData() {
  const meta = (await db.getAll("meta")).filter((m) => m.k !== "fileHandle");
  return {
    app: "filings-desk", version: 1, exportedAt: Date.now(), settings: { ...settings, key: "" },
    ann: await db.getAll("ann"), actions: await db.getAll("actions"), scrips: await db.getAll("scrips"), meta,
  };
}
async function downloadBackup() {
  const data = await exportData();
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const d = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const aEl = Object.assign(document.createElement("a"), { href: url, download: `filings-desk-${d}.json` });
  document.body.appendChild(aEl); aEl.click(); aEl.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  log(`Exported ${data.ann.length} announcements`);
}
async function importData(file) {
  const data = JSON.parse(await file.text());
  if (data.app !== "filings-desk") throw new Error("This is not a Filings Desk backup");
  const chunk = async (store, arr) => { for (let i = 0; i < arr.length; i += 2000) await db.putMany(store, arr.slice(i, i + 2000)); };
  await chunk("ann", data.ann || []);
  await chunk("actions", data.actions || []);
  if ((data.scrips || []).length) await chunk("scrips", data.scrips);
  for (const m of data.meta || []) {
    if (m.k.startsWith("wm_")) {
      const cur = await db.getMeta(m.k);
      if (!cur || m.v > cur) await db.setMeta(m.k, m.v);
    } else if (["groups", "masterAt", "actionsAt"].includes(m.k)) await db.put("meta", m);
  }
  log(`Imported ${(data.ann || []).length} announcements, ${(data.actions || []).length} corporate actions`);
  await afterDataChange();
  toast("Backup imported");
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
    log(`Auto-saved to file ${h.name}`);
    showFileInfo();
  } catch (e) { log("Auto-save failed: " + e.message, "warn"); }
}
async function linkFile() {
  if (!window.showSaveFilePicker) { toast("This browser can't keep a file linked. Use Export backup instead (works everywhere)."); return; }
  try {
    const h = await window.showSaveFilePicker({ suggestedName: "filings-desk-data.json", types: [{ description: "Filings Desk data", accept: { "application/json": [".json"] } }] });
    await db.setMeta("fileHandle", h);
    await autosave();
    toast("Linked. The file is updated after every fetch / read.");
  } catch (e) { if (e.name !== "AbortError") toast("Could not link file: " + e.message); }
}
async function showFileInfo() {
  const h = await db.getMeta("fileHandle");
  const at = await db.getMeta("fileSavedAt");
  $("fileInfo").textContent = h ? `Linked: ${h.name}${at ? " · saved " + fmtIST(at) : ""}` : "";
}

async function renderStats() {
  const [total, done, pending, failed, acts] = await Promise.all([
    db.count("ann"), db.count("ann", "status", "done"), db.count("ann", "status", "pending"), db.count("ann", "status", "failed"), db.count("actions"),
  ]);
  let usage = "";
  if (navigator.storage?.estimate) {
    const e = await navigator.storage.estimate();
    usage = `${((e.usage || 0) / 1048576).toFixed(1)} MB`;
  }
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  const s = (n, l) => `<div class="stat"><b>${typeof n === "number" ? n.toLocaleString() : n}</b><span>${l}</span></div>`;
  $("stats").innerHTML = s(total, "announcements") + s(done, "docs read (text saved)") + s(pending, "docs not read yet") + s(failed, "docs failed") +
    s(acts, "corporate actions") + s(master.size, "companies in master") + s(usage || "—", persisted ? "storage used · protected" : "storage used");
}

async function afterDataChange() {
  await loadMaster();
  await loadGroups();
  await refreshWatermarkUI();
  await refreshPending();
  await renderStats();
  await renderAnn();
  await renderActions();
}

// ---------------- settings UI ----------------
function settingsToUI() {
  $("sRelay").value = settings.relay;
  $("sKey").value = settings.key;
  $("sOverlap").value = settings.overlap;
  $("sMaxPages").value = settings.maxPages;
  $("sNse").checked = settings.nse;
  $("sBse").checked = settings.bse;
  $("sAutoRead").checked = settings.autoRead;
  $("sOcr").checked = settings.ocr;
  $("sActions").checked = settings.actionsOnFetch;
}
function bindSettings() {
  $("btnSaveRelay").addEventListener("click", () => {
    settings.relay = $("sRelay").value.trim();
    settings.key = $("sKey").value.trim();
    saveSettings();
    toast("Relay saved");
  });
  $("btnTestRelay").addEventListener("click", async () => {
    settings.relay = $("sRelay").value.trim(); settings.key = $("sKey").value.trim(); saveSettings();
    const st = $("relayStatus");
    st.textContent = "Testing…";
    try {
      await relay().ping();
      st.textContent = "✓ Relay reachable. Checking exchanges…";
      const r = relay();
      const now = Date.now();
      const bits = [];
      try { await fetchBseAnnouncements(r, startOfDayIST(now), now, now, 1); bits.push("BSE ✓"); } catch (e) { bits.push("BSE ✗ " + e.message); }
      try { const x = await fetchNseAnnouncements(r, startOfDayIST(now), now); bits.push(x.via === "api" ? "NSE ✓" : "NSE ✓ (RSS fallback)"); } catch (e) { bits.push("NSE ✗ " + e.message); }
      st.textContent = "✓ Relay reachable · " + bits.join(" · ");
    } catch (e) { st.textContent = "✗ " + e.message; }
  });
  $("btnSaveFetch").addEventListener("click", async () => {
    settings.overlap = Math.max(0, Number($("sOverlap").value) || 0);
    settings.maxPages = Math.max(1, Number($("sMaxPages").value) || 150);
    settings.nse = $("sNse").checked; settings.bse = $("sBse").checked;
    settings.autoRead = $("sAutoRead").checked; settings.ocr = $("sOcr").checked;
    settings.actionsOnFetch = $("sActions").checked;
    saveSettings();
    for (const ex of ["NSE", "BSE"]) {
      const v = fromInputValue($("wm" + ex).value);
      if (v) await db.setMeta("wm_" + ex, v); else await db.del("meta", "wm_" + ex);
    }
    await refreshWatermarkUI();
    toast("Fetch settings saved");
  });
  $("btnMaster").addEventListener("click", async () => {
    if (busy) return;
    if (!settings.relay) { toast("Set your relay URL first."); return; }
    setBusy(true);
    try {
      progress("Downloading script master (NSE + BSE lists)…", null);
      const recs = await fetchScripMaster(relay(), log);
      if (recs.length < 100) throw new Error("Too few companies received — keeping the old master");
      await db.clear("scrips");
      for (let i = 0; i < recs.length; i += 2000) await db.putMany("scrips", recs.slice(i, i + 2000));
      await db.setMeta("masterAt", Date.now());
      toast(`Script master updated: ${recs.length} companies`);
    } catch (e) { toast(e.message); log("Script master: " + e.message, "err"); }
    finally { progressDone(); setBusy(false); await afterDataChange(); }
  });
  $("btnSaveGroups").addEventListener("click", async () => {
    await db.setMeta("groups", $("sGroups").value);
    await loadGroups();
    toast("Groups saved");
    renderAnn();
  });
  $("btnExport").addEventListener("click", downloadBackup);
  $("importFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try { await importData(f); } catch (err) { toast("Import failed: " + err.message); }
  });
  $("btnLinkFile").addEventListener("click", linkFile);
  $("btnRetryFailed").addEventListener("click", () => processDocs(null, { includeFailed: true }));
  $("btnClear").addEventListener("click", async () => {
    if (!confirm("Delete ALL announcements, corporate actions, script master and watermarks stored in this browser? This cannot be undone. (Export a backup first if you need it.)")) return;
    for (const s of ["ann", "actions", "scrips", "meta"]) await db.clear(s);
    toast("All data deleted");
    await afterDataChange();
  });
}

// ---------------- tabs ----------------
function switchTab(t) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === t));
  for (const p of ["ann", "act", "data"]) $("tab-" + p).classList.toggle("hidden", p !== t);
  localStorage.setItem("fd.tab", t);
  if (t === "data") renderStats();
  if (t === "act") renderActions();
}

// ---------------- boot ----------------
async function boot() {
  await db.openDB();
  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  $("btnFetch").addEventListener("click", doFetch);
  $("btnProcess").addEventListener("click", () => processDocs(null));
  $("btnProcessVisible").addEventListener("click", () => processDocs(lastResults.filter((a) => a.status === "pending" || a.status === "failed").map((a) => a.id), { includeFailed: true }));
  $("btnStop").addEventListener("click", () => { stopFlag = true; $("progressText").textContent = "Stopping after current item…"; });
  $("btnFetchActions").addEventListener("click", () => refreshActions(false));
  for (const id of ["aScript", "aPurpose", "aExchange", "aWhen"]) $(id).addEventListener(id === "aScript" ? "input" : "change", debounce(renderActions, 250));
  bindFilters();
  bindSettings();
  settingsToUI();
  filtersToUI();
  await afterDataChange();
  showFileInfo();
  switchTab(localStorage.getItem("fd.tab") || (settings.relay ? "ann" : "data"));
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
  if (!settings.relay) log("Welcome! Set your relay URL in Data & settings, then tap Fetch.");
}

boot().catch((e) => { console.error(e); toast("Startup error: " + e.message, 10000); });
window.__fd = { db, settings, processDocs, doFetch }; // handy for debugging in the console
