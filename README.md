# Filings Desk — BSE & NSE announcements (v1)

A web app (works on phones and laptops) that fetches corporate announcements and corporate actions from NSE and BSE **only when you tap Fetch**.
For each filing it reads **page 1 of the PDF** (digital text, or OCR when the page is scanned), keeps that text, and throws the PDF away.
Filings are sorted into types (results, board meeting, dividend, orders…) with regex rules, and the PDF button opens the original file on the NSE/BSE site.

Everything is stored **in your browser on that device** (IndexedDB). You can back it up to a file and move it between devices.

```
GitHub Pages (the app)  ──►  your relay  ──►  nseindia.com / bseindia.com
       │                      (Cloudflare Worker, free — or local-relay on your laptop)
       └── IndexedDB on your phone/laptop  (+ Export/Import .json, or auto-save to a file on desktop)
```

## Why a relay is needed
Browsers block a page on `github.io` from reading data from other websites unless those sites allow it (CORS), and NSE/BSE don't.
The relay is about 100 lines of code. It only fetches from `nseindia.com` / `bseindia.com`, adds the "allowed" header, and stores nothing.

---

## 1. Put the app on GitHub Pages
1. Create a new GitHub repository, e.g. `filings-desk`.
2. Upload everything in this folder **except** the `relay/` folder (uploading it does no harm either):
   `index.html`, `manifest.webmanifest`, `sw.js`, `icon.svg`, `css/`, `js/`.
3. Repo → **Settings → Pages** → Source: *Deploy from a branch* → Branch `main`, folder `/ (root)` → Save.
4. After about a minute the app is live at `https://<your-username>.github.io/filings-desk/`.
5. On your phone, open that link and choose **Add to Home Screen** to use it like an app.

## 2. Set up the relay (pick one)

### Option A — Cloudflare Worker (free, works from phone and laptop)
1. Sign up at dash.cloudflare.com → **Workers & Pages → Create → Create Worker** → name it `filings-relay` → Deploy.
2. Click **Edit code**, delete the sample, paste all of `relay/worker.js`, then **Deploy**.
3. Copy the Worker URL, e.g. `https://filings-relay.<you>.workers.dev`.
4. Optional, recommended: Worker → **Settings → Variables** → add `APP_KEY` = any secret word. Enter the same word in the app. Without a key, anyone who finds your Worker URL could use it, though only for NSE/BSE.

(With Node.js installed you can deploy instead with: `cd relay && npx wrangler deploy`.)

### Option B — Local relay on your laptop
NSE sometimes blocks cloud servers, including Cloudflare. If NSE fetches fail through the Worker, run the relay on your own internet connection:
```
cd relay
node local-relay.mjs          # needs Node.js 18+; no installs
```
Then use `http://localhost:8787` as the relay URL in the app on that laptop.
(It's fine to use the Worker on your phone and the local relay on your laptop.)

## 3. First run
1. Open the app → **Data & settings** → paste the relay URL (and key, if set) → **Test relay**. You should see `BSE ✓ · NSE ✓`.
2. **Update script master** (takes a few seconds). This links NSE symbol ↔ BSE code ↔ ISIN and adds sectors. Repeat about once a month.
3. Go to **Announcements** → tap **⟳ Fetch**.
   - On the very first fetch, the app gets everything since **00:00 today (IST)**. For more history, set "NSE/BSE fetched up to" to an earlier date in Data & settings first.
   - After that, each fetch only gets filings **after the last one you have** (minus a 10-minute overlap so late-published filings aren't missed; duplicates are skipped by ID).
4. Documents are read automatically after a fetch ("Read docs right after fetch"). You can also use **📄 Read docs** at any time, or **Read docs in this list** to read only the filings you've filtered.

## Using it
- **Filters:** script (symbol / BSE code / name), date-time range (IST), exchange, type, sector, your own groups, free-text search (subject + page-1 text).
- **Distribution panel:** counts by type and by sector for the current filters. Click a bar to filter.
- **Group by:** type, sector or script.
- **Hide NSE/BSE duplicates:** the same company filing the same type within ~20 minutes on both exchanges is shown once, with both PDF buttons.
- **Card:** type tags, how the text was obtained (`text` = digital, `OCR text` = scanned), facts found by regex (dividend per share, record date, meeting date), page-1 text, and **⬇ PDF** buttons that open the original on NSE/BSE.
- **Corporate actions tab:** ex-dates from 30 days back to 120 days ahead (dividend, bonus, split, rights, buyback…). It refreshes on every Fetch by default.
- **My groups** (Data & settings): lines like `Watchlist: RELIANCE, TCS, 500325`.

## Your data
- Stored in the browser's IndexedDB on each device. The app asks the browser to protect it from automatic cleanup.
- **Export backup** downloads a `.json` file (works on phone and laptop). **Import backup** merges it on another device.
- **Auto-save to a file** (Chrome/Edge on a laptop) links a `.json` file on disk that is rewritten after every fetch / read.
- Clearing site data in the browser deletes the stored filings, so export now and then.
- Size: only page-1 text is kept (max 3,000 characters per filing). Thousands of filings take a few MB.

## How classification works (no AI)
`js/classify.js` lists each type with regex patterns and weights. A match in the exchange's subject counts ×3, in the exchange's detail/category ×2, and in the page-1 text ×1. The highest score becomes the main type, and other strong matches become extra tags.
To add or adjust a type, edit the `CATEGORIES` list. Script identity comes from the exchange data (symbol / scrip code / ISIN). Regexes on page 1 (`Scrip Code: 500325`, `Symbol: TCS`, ISIN) fill gaps, e.g. for NSE RSS items.

## Good to know
- NSE/BSE don't offer an official free API. This app uses the same JSON the exchanges' own websites use. It works today but can change without notice. If a fetch breaks, the Activity log (Data & settings) shows which call failed. The field mapping is in `normNse` / `normBse` in `js/sources.js`.
- If NSE's JSON API is blocked, the app falls back to NSE's official RSS feed automatically. RSS has fewer fields.
- OCR runs in your browser (Tesseract.js). The first OCR downloads its English model (~10 MB), then it's cached. OCR is slow on phones (several seconds per page). You can turn it off in settings and run it on a laptop instead.
- BSE moves older attachments from `AttachLive` to `AttachHis`. The app tries both, and each card has an "alt link".
- For personal/research use. Redistributing exchange data commercially needs a licence from the exchange or a vendor.

## Files
```
index.html, css/app.css      UI
js/app.js                    app logic (fetch, read docs, filters, export/import)
js/sources.js                NSE/BSE endpoints + field mapping
js/extract.js                page-1 text: pdf.js, OCR fallback with Tesseract.js
js/classify.js               regex types + entity/fact extraction
js/db.js, js/util.js         storage + date helpers (all times IST)
sw.js, manifest.webmanifest  installable / offline app shell
relay/worker.js              Cloudflare Worker relay
relay/local-relay.mjs        same relay for your laptop
```
