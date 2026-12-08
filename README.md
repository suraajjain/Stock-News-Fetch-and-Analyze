# NSE Filings

A simple, mobile-friendly web app for NSE corporate announcements and corporate actions.
Tap **Fetch** to get new filings. Filter by stock, time, type and sector, and open the original PDF on NSE with one tap.
Everything is saved in your browser on that device. Nothing runs in the background.

```
GitHub Pages (the app)  ──►  your relay  ──►  nseindia.com
                                                 PDFs open directly from NSE in your browser
```

## What it does
- **Fetch on demand:** each tap gets only filings newer than the last one you have (with a 10-minute overlap so late-published filings aren't missed). Duplicates are skipped.
- **Types:** every filing is tagged from its subject with regex rules: Results, Board Meeting, Dividend, Orders, M&A, Credit Rating, Investor Meet, Management, Insider, AGM, Legal/Tax and more. The type chips show how many filings of each type you have.
- **Sectors:** come from NSE's company lists (Settings → Update stock list).
- **Older filings:** pick any past period and download it from NSE. In Filings → *Custom*, choose From/To and tap **Get these dates from NSE**, or use Settings → **Fetch older filings** (Last 7 / 30 / 90 days or your own dates, up to a year at a time). It fetches one day at a time; tap again to stop. Already-saved filings are skipped. Old dates need NSE's full data feed (not the RSS feed), so if NSE blocks your Cloudflare Worker, use the local relay for this.
- **Filters:** search by stock symbol or by words; Today / 3 / 7 / 30 days / All / custom date-time; type chips; sector; ★ watchlist.
- **View by:** date (default), type, sector or stock.
- **Open PDF:** opens the filing straight from NSE. **Share** uses your phone's share sheet.
- **Corporate actions tab:** upcoming and recent ex-dates (dividend, bonus, split, rights, buyback, AGM).
- **Backup:** Export / Import a `.json` file to keep your data or move it between phone and laptop. On a laptop with Chrome/Edge you can also auto-save to a file.

## Setup

### 1. Turn on GitHub Pages
Repo → **Settings → Pages** → *Deploy from a branch* → `main` / `(root)` → Save.
The app will be at `https://<user>.github.io/<repo>/`. On your phone, open it and choose **Add to Home Screen**.

### 2. Set up the relay
Browsers don't let a page on github.io read NSE's data (CORS). The relay is a tiny program that fetches from NSE for the app. It only talks to NSE/BSE and stores nothing.

**Cloudflare Worker (free, works from phone and laptop)**
1. dash.cloudflare.com → **Workers & Pages → Create → Create Worker** → name it `filings-relay` → Deploy.
2. **Edit code** → delete the sample → paste all of `relay/worker.js` → **Deploy**.
3. Copy the Worker URL (`https://filings-relay.<you>.workers.dev`). Open `<url>/?ping=1` and you should see `ok`.
4. Optional: Worker → Settings → Variables → add `APP_KEY` = a secret word, and enter the same word in the app.

**Local relay on your laptop (if NSE blocks the Worker)**
```
cd relay
node local-relay.mjs      # Node.js 18+, no installs needed
```
Then use `http://localhost:8787` as the relay URL on that laptop.
To use it from your phone too: `cloudflared tunnel --url http://localhost:8787` and use the `https://….trycloudflare.com` address it prints.

### 3. First run
Settings → paste the relay URL → **Save & test** → **Update stock list** → go to Filings → **Fetch**.

What the test result means:
- **"All good — NSE data feed works"**: full data (symbol, ISIN, description).
- **"Works via NSE RSS feed"**: NSE blocked its main data feed for this relay, so the app uses NSE's official RSS feed instead. It's fine for daily use. RSS only holds the most recent filings, so fetch at least once or twice a day to avoid gaps. The local relay usually gets the full feed.

## Files
```
index.html, css/app.css      UI
js/app.js                    app logic: fetch, filters, views, backup
js/sources.js                NSE endpoints + field mapping (API and RSS)
js/classify.js               regex rules for filing types — edit to add/adjust types
js/db.js, js/util.js         browser storage + IST date helpers
sw.js, manifest.webmanifest  installable app / offline shell
relay/worker.js              Cloudflare Worker relay
relay/local-relay.mjs        same relay for your laptop
```

## Good to know
- NSE has no official free API. The app uses the same data NSE's website uses, plus its RSS feed. These can change without notice; the Settings → Activity log shows what failed.
- Data lives in your browser. Clearing site data deletes it, so export a backup now and then.
- For personal use. Redistributing exchange data commercially needs a licence.
