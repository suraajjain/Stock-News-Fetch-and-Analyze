// Rule-based (regex) classification of filings. No AI needed.
// Each category has patterns; matches in the exchange subject count 3x,
// in the exchange detail/category 2x, and in the first-page PDF text 1x.

export const CATEGORIES = [
  { id: "results", label: "Financial Results", color: "#2563eb", re: [
    [/financial results?|quarterly results?|(un)?audited (standalone|consolidated)?\s*(financial )?results|results for the (quarter|period|half|year)|integrated filing.{0,20}financ/i, 4],
    [/regulation\s*33\b|reg\.?\s*33\b/i, 2],
    [/statement of (standalone|consolidated) (un)?audited/i, 3]] },
  { id: "board", label: "Board Meeting", color: "#7c3aed", re: [
    [/board meeting|meeting of the board|outcome of (the )?(board )?meeting|intimation of (the )?board/i, 3],
    [/regulation\s*29\b(?!.*SAST)/i, 1]] },
  { id: "dividend", label: "Dividend", color: "#059669", re: [[/dividend/i, 3]] },
  { id: "bonus_split", label: "Bonus / Split", color: "#0d9488", re: [[/bonus (issue|shares?)|sub-?division|stock split|split of (equity )?shares/i, 4]] },
  { id: "buyback", label: "Buyback", color: "#0891b2", re: [[/buy-?back/i, 4]] },
  { id: "fundraise", label: "Fund Raising", color: "#ca8a04", re: [
    [/\bQIP\b|qualified institutions? placement|preferential (issue|allotment|basis)|rights issue|fund ?rais|raising of funds/i, 4],
    [/non-?convertible debentures?|\bNCDs?\b|commercial papers?|warrants/i, 2]] },
  { id: "allotment", label: "Allotment / ESOP", color: "#a16207", re: [[/allotment of|allotted|\bESOP|\bESOS\b|employee stock option/i, 3]] },
  { id: "mna", label: "M&A / Restructuring", color: "#db2777", re: [
    [/acquisition|amalgamation|merger|de-?merger|scheme of arrangement|joint venture|slump sale|divest/i, 3],
    [/incorporation of (a |wholly[- ]owned )?subsidiary|acquire[sd]? /i, 2]] },
  { id: "orders", label: "Orders / Contracts", color: "#ea580c", re: [
    [/order (win|inflow|book|received|worth)|bag(s|ged|ging) (an? )?(new )?orders?|receipt of (an? |new )?(work )?orders?|letter of (award|intent|acceptance)|\bLoA\b|\bLOI\b|work order|purchase order|contract (awarded|received|worth)|awarded (a |the )?contract/i, 4]] },
  { id: "rating", label: "Credit Rating", color: "#4f46e5", re: [[/credit rating|rating action|ratings? (reaffirm|upgrade|downgrade|assign)|\bCRISIL\b|\bICRA\b|CARE ratings|india ratings|acuit[eé]/i, 4]] },
  { id: "investor", label: "Investor / Analyst Meet", color: "#0284c7", re: [
    [/analysts?|investors? (meet|call|conference|presentation)|earnings call|conference call|con-?call|institutional investors?|transcript|audio recording|investor presentation/i, 3]] },
  { id: "press", label: "Press Release / Clarification", color: "#64748b", re: [[/press release|media release|clarification|media report|news item/i, 3]] },
  { id: "newspaper", label: "Newspaper Publication", color: "#94a3b8", re: [[/newspaper (publication|advertisement)|published in (the )?newspapers?|copies of newspaper/i, 4]] },
  { id: "agm", label: "AGM / EGM / Postal Ballot", color: "#16a34a", re: [
    [/annual general meeting|\bAGM\b|\bEGM\b|extra-?ordinary general meeting|postal ballot|e-?voting|scrutini[sz]er|voting results/i, 3],
    [/book closure/i, 2]] },
  { id: "management", label: "Management Change", color: "#be123c", re: [
    [/appointment|re-?appointment|resignation|cessation|change in (directors?|management|KMP|key managerial)|senior management/i, 3],
    [/chief (executive|financial|operating)|managing director|company secretary|independent director|\bCFO\b|\bCEO\b/i, 1]] },
  { id: "insider", label: "Insider / Shareholding", color: "#9333ea", re: [
    [/\bSAST\b|substantial acquisition|insider trading|prohibition of insider|\bPIT\b|pledge|encumbrance|shareholding pattern|regulation\s*(29|31)\s*\(|reg\.?\s*(29|31)\b/i, 3],
    [/disclosure.{0,40}(promoter|acquirer)/i, 2]] },
  { id: "trading_window", label: "Trading Window", color: "#78716c", re: [[/trading window/i, 5]] },
  { id: "compliance", label: "Compliance / Certificates", color: "#6b7280", re: [
    [/74\s*\(\s*5\s*\)|secretarial compliance|compliance certificate|loss of share certificates?|duplicate share|investor (grievance|complaints)|corporate governance|statement of deviation|regulation\s*(7|39|40|57|61)\b|certificate under/i, 3]] },
  { id: "legal", label: "Legal / Tax / Penalty", color: "#b91c1c", re: [
    [/penalty|litigation|show cause|tax demand|demand (notice|order)|\bGST\b.{0,30}(order|demand|notice)|income tax|SEBI order|\bNCLT\b|\bNCLAT\b|high court|supreme court|arbitra(tion|l)|fine (imposed|levied)|adjudication/i, 3]] },
  { id: "annual_report", label: "Annual Report / BRSR", color: "#57534e", re: [[/annual report|business responsibility|\bBRSR\b/i, 4]] },
  { id: "others", label: "Others", color: "#a8a29e", re: [] },
];
export const CAT_BY_ID = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

export function classify(a) {
  const subj = `${a.subject || ""} ${a.exCategory || ""}`;
  const det = a.detail || "";
  const page = (a.firstPageText || "").slice(0, 2500);
  const scores = {};
  for (const c of CATEGORIES) {
    let s = 0;
    for (const [re, w] of c.re) {
      if (re.test(subj)) s += w * 3;
      if (det && re.test(det)) s += w * 2;
      if (page && re.test(page)) s += w;
    }
    if (s) scores[c.id] = s;
  }
  // Results filings almost always mention the board meeting; prefer results then.
  if (scores.results && scores.board && scores.results >= 9) scores.board = Math.min(scores.board, scores.results - 1);
  const ranked = Object.entries(scores).sort((x, y) => y[1] - x[1]);
  const category = ranked.length ? ranked[0][0] : "others";
  const top = ranked.length ? ranked[0][1] : 0;
  const tags = ranked.filter(([, s]) => s >= Math.max(3, top * 0.34)).map(([id]) => id).slice(0, 4);
  if (!tags.includes(category)) tags.unshift(category);
  return { category, tags };
}

// ---------- Entity / fact extraction from first-page text ----------
const RE_ISIN = /\bIN[A-Z0-9]{9}\d\b/g;
const RE_SCRIP = /(?:scrip|security|stock|bse)\s*(?:code|id)\s*(?:no\.?|number)?\s*[:\-–.]?\s*(\d{6})\b/gi;
const RE_SYMBOL = /(?:nse\s*)?(?:trading\s*)?symbol\s*[:\-–.]?\s*([A-Z][A-Z0-9&\-]{1,19})\b/g;
const MONTHS = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DATE = `(\\d{1,2}(?:st|nd|rd|th)?[\\s\\-./,]*${MONTHS}[\\s\\-./,]*\\d{4}|${MONTHS}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s*\\d{4}|\\d{1,2}[./-]\\d{1,2}[./-]\\d{2,4})`;
const RE_RECORD = new RegExp(`record date[^\\n]{0,60}?${DATE}`, "i");
const RE_MEETING = new RegExp(`(?:board meeting|meeting of the board(?: of directors)?)[^\\n]{0,90}?(?:on|held on|scheduled (?:to be held )?on|dated)\\s*(?:[A-Za-z]+,?\\s*)?${DATE}`, "i");
const RE_DIV = /(?:dividend[^.\n]{0,80}?)(?:₹|rs\.?|inr|rupees)\s*([\d]+(?:\.\d+)?)\s*(?:\/-)?\s*(?:\(.*?\)\s*)?per\s*(?:equity\s*)?share/i;
const RE_DIV_PCT = /dividend[^.\n]{0,60}?(\d+(?:\.\d+)?)\s*%/i;

export function extractEntities(text) {
  const t = text || "";
  const uniq = (arr) => [...new Set(arr)];
  const isins = uniq((t.match(RE_ISIN) || []).filter((x) => /^IN[EF9]/.test(x)));
  const scripCodes = uniq([...t.matchAll(RE_SCRIP)].map((m) => m[1]));
  const symbols = uniq([...t.matchAll(RE_SYMBOL)].map((m) => m[1]).filter((s) => !/^(AND|THE|OF|NSE|BSE|LTD|LIMITED|CODE|NO)$/.test(s)));
  const facts = {};
  let m;
  if ((m = RE_DIV.exec(t))) facts.dividend = `₹${m[1]} per share`;
  else if ((m = RE_DIV_PCT.exec(t))) facts.dividend = `${m[1]}%`;
  if ((m = RE_RECORD.exec(t))) facts.recordDate = m[1].replace(/\s+/g, " ").trim();
  if ((m = RE_MEETING.exec(t))) facts.meetingDate = m[1].replace(/\s+/g, " ").trim();
  return { isins, scripCodes, symbols, facts };
}
