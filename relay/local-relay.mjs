// Filings Desk relay — local version for your laptop (Node.js 18 or newer, no installs needed).
// Runs the same logic as worker.js on http://localhost:8787
//
//   node local-relay.mjs            (default port 8787)
//   PORT=9000 node local-relay.mjs
//
// Then in the app: Settings → Relay URL → http://localhost:8787
// Useful if NSE blocks the Cloudflare Worker: your home internet connection usually works.

import http from "node:http";
import worker from "./worker.js";

const PORT = Number(process.env.PORT || 8787);
const env = { APP_KEY: process.env.APP_KEY || "" };

http
  .createServer(async (req, res) => {
    try {
      const url = `http://localhost:${PORT}${req.url}`;
      const request = new Request(url, { method: req.method, headers: req.headers });
      const response = await worker.fetch(request, env);
      const headers = {};
      response.headers.forEach((v, k) => (headers[k] = v));
      res.writeHead(response.status, headers);
      if (response.body) {
        const buf = Buffer.from(await response.arrayBuffer());
        res.end(buf);
      } else res.end();
      const u = new URL(url).searchParams.get("url");
      if (u) console.log(new Date().toLocaleTimeString(), response.status, u.slice(0, 110));
    } catch (e) {
      res.writeHead(500, { "Access-Control-Allow-Origin": "*" });
      res.end("relay error: " + e.message);
    }
  })
  .listen(PORT, () => console.log(`Filings Desk local relay running on http://localhost:${PORT}`));
