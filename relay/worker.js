// Filings Desk relay — Cloudflare Worker
// Forwards GET requests ONLY to nseindia.com / bseindia.com and adds CORS headers,
// so the GitHub Pages app can read exchange data from the browser.
//
// Usage from the app:  https://<your-worker>.workers.dev/?url=<encoded exchange URL>
//
// Optional: set an environment variable APP_KEY in the Worker settings and the same
// key in the app's Settings. Requests without the key are then rejected.

const ALLOWED_HOSTS = [/(^|\.)nseindia\.com$/i, /(^|\.)bseindia\.com$/i];
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

let nseCookie = "";
let nseCookieAt = 0;
const COOKIE_TTL_MS = 4 * 60 * 1000;

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "X-App-Key, Content-Type",
    "Access-Control-Expose-Headers": "X-Upstream-Status",
  };
}

function textResponse(msg, status) {
  return new Response(msg, { status, headers: { "Content-Type": "text/plain", ...corsHeaders() } });
}

function readSetCookies(headers) {
  let list = [];
  if (typeof headers.getSetCookie === "function") list = headers.getSetCookie();
  else if (typeof headers.getAll === "function") list = headers.getAll("Set-Cookie");
  else {
    const raw = headers.get("set-cookie");
    if (raw) list = raw.split(/,(?=\s*[A-Za-z0-9_\-]+=)/);
  }
  return list.map((c) => c.split(";")[0].trim()).filter(Boolean);
}

async function getNseCookie(force) {
  if (!force && nseCookie && Date.now() - nseCookieAt < COOKIE_TTL_MS) return nseCookie;
  const jar = new Map();
  for (const page of ["https://www.nseindia.com/", "https://www.nseindia.com/companies-listing/corporate-filings-announcements"]) {
    try {
      const r = await fetch(page, {
        headers: {
          "User-Agent": UA,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
        },
        redirect: "follow",
      });
      for (const c of readSetCookies(r.headers)) {
        const i = c.indexOf("=");
        if (i > 0) jar.set(c.slice(0, i), c.slice(i + 1));
      }
      await r.arrayBuffer().catch(() => {});
    } catch (e) {
      /* ignore and try next page */
    }
  }
  nseCookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  nseCookieAt = Date.now();
  return nseCookie;
}

async function relay(target) {
  const isNse = /nseindia\.com$/i.test(target.hostname);
  const isNseApi = isNse && target.hostname.toLowerCase() === "www.nseindia.com" && target.pathname.startsWith("/api/");
  const headers = {
    "User-Agent": UA,
    Accept: "application/json, text/plain, application/pdf, */*",
    "Accept-Language": "en-US,en;q=0.9",
  };
  if (isNse) {
    headers.Referer = "https://www.nseindia.com/";
  } else {
    headers.Referer = "https://www.bseindia.com/";
    headers.Origin = "https://www.bseindia.com";
  }
  if (isNseApi) headers.Cookie = await getNseCookie(false);

  let r = await fetch(target.toString(), { headers, redirect: "follow" });
  if (isNseApi && (r.status === 401 || r.status === 403)) {
    headers.Cookie = await getNseCookie(true);
    r = await fetch(target.toString(), { headers, redirect: "follow" });
  }
  const out = new Headers(corsHeaders());
  out.set("Content-Type", r.headers.get("Content-Type") || "application/octet-stream");
  out.set("X-Upstream-Status", String(r.status));
  out.set("Cache-Control", "no-store");
  return new Response(r.body, { status: r.status, headers: out });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
    if (request.method !== "GET") return textResponse("Only GET is allowed", 405);

    const params = new URL(request.url).searchParams;
    if (params.has("ping")) return textResponse("ok", 200);

    if (env && env.APP_KEY) {
      const key = request.headers.get("X-App-Key") || params.get("key");
      if (key !== env.APP_KEY) return textResponse("Bad or missing app key", 401);
    }

    const raw = params.get("url");
    if (!raw) return textResponse("Missing ?url=", 400);
    let target;
    try {
      target = new URL(raw);
    } catch {
      return textResponse("Invalid url", 400);
    }
    if (target.protocol !== "https:" || !ALLOWED_HOSTS.some((re) => re.test(target.hostname))) {
      return textResponse("Host not allowed", 403);
    }
    try {
      return await relay(target);
    } catch (e) {
      return textResponse("Upstream error: " + (e && e.message ? e.message : e), 502);
    }
  },
};
