// Rule-based (regex) classification of NSE filings by their subject.
// A match in the NSE subject counts 3x, in the attachment description 1x.
// To add or tweak a type, edit this list.

export const CATEGORIES = [
  { id: "results", label: "Results", color: "#2563eb", re: [
    [/financial results?|quarterly results?|(un)?audited (standalone |consolidated )?(financial )?results|results for the (quarter|period|half|year)|integrated filing.{0,20}financ/i, 4],
    [/regulation\s*33\b|reg\.?\s*33\b/i, 2]] },
  { id: "board", label: "Board Meeting", color: "#7c3aed", re: [
    [/board meeting|meeting of the board|outcome of (the )?(board )?meeting|intimation of (the )?board/i, 3]] },
  { id: "dividend", label: "Dividend", color: "#059669", re: [[/dividend/i, 3]] },
  { id: "bonus_split", label: "Bonus / Split", color: "#0d9488", re: [[/bonus (issue|shares?)|sub-?division|stock split|split of (equity )?shares/i, 4]] },
  { id: "buyback", label: "Buyback", color: "#0891b2", re: [[/buy-?back/i, 4]] },
  { id: "fundraise", label: "Fund Raising", color: "#ca8a04", re: [
    [/\bQIP\b|qualified institutions? placement|preferential (issue|allotment|basis)|rights issue|fund ?rais|raising of funds/i, 4],
    [/non-?convertible debentures?|\bNCDs?\b|commercial papers?|warrants/i, 2]] },
  { id: "allotment", label: "Allotment / ESOP", color: "#a16207", re: [[/allotment|allotted|\bESOP|\bESOS\b|employee stock option/i, 3]] },
  { id: "mna", label: "M&A", color: "#db2777", re: [
    [/acquisition|amalgamation|merger|de-?merger|scheme of arrangement|joint venture|slump sale|divest/i, 3],
    [/incorporation of (a |wholly[- ]owned )?subsidiary|acquire[sd]? /i, 2]] },
  { id: "orders", label: "Orders", color: "#ea580c", re: [
    [/order (win|inflow|book|received|worth)|bag(s|ged|ging) (an? )?(new )?orders?|receipt of (an? |new )?(work )?orders?|letter of (award|intent|acceptance)|\bLoA\b|\bLOI\b|work order|purchase order|contract (awarded|received|worth)|awarded (a |the )?contract|bagging/i, 4]] },
  { id: "rating", label: "Credit Rating", color: "#4f46e5", re: [[/credit rating|rating action|ratings? (reaffirm|upgrade|downgrade|assign)|\bCRISIL\b|\bICRA\b|CARE ratings|india ratings|acuit[eé]/i, 4]] },
  { id: "investor", label: "Investor Meet", color: "#0284c7", re: [
    [/analysts?|investors? (meet|call|conference|presentation)|earnings call|conference call|con-?call|institutional investors?|transcript|audio recording|investor presentation/i, 3]] },
  { id: "press", label: "Press Release", color: "#475569", re: [[/press release|media release|clarification|media report|news item/i, 3]] },
  { id: "agm", label: "AGM / EGM", color: "#16a34a", re: [
    [/annual general meeting|\bAGM\b|\bEGM\b|extra-?ordinary general meeting|postal ballot|e-?voting|scrutini[sz]er|voting results/i, 3],
    [/book closure/i, 2]] },
  { id: "management", label: "Management", color: "#be123c", re: [
    [/appointment|re-?appointment|resignation|cessation|change in (directors?|management|KMP|key managerial)|senior management/i, 3],
    [/chief (executive|financial|operating)|managing director|company secretary|independent director|\bCFO\b|\bCEO\b/i, 1]] },
  { id: "insider", label: "Insider / Holding", color: "#9333ea", re: [
    [/\bSAST\b|substantial acquisition|insider trading|prohibition of insider|\bPIT\b|pledge|encumbrance|shareholding pattern|regulation\s*(29|31)\s*\(|reg\.?\s*(29|31)\b/i, 3]] },
  { id: "legal", label: "Legal / Tax", color: "#b91c1c", re: [
    [/penalty|litigation|show cause|tax demand|demand (notice|order)|\bGST\b|income tax|SEBI order|\bNCLT\b|\bNCLAT\b|high court|supreme court|arbitra(tion|l)|fine (imposed|levied)|adjudication/i, 3]] },
  { id: "newspaper", label: "Newspaper", color: "#94a3b8", re: [[/newspaper|copy of (the )?(newspaper|publication)/i, 4]] },
  { id: "trading_window", label: "Trading Window", color: "#78716c", re: [[/trading window/i, 5]] },
  { id: "compliance", label: "Compliance", color: "#6b7280", re: [
    [/74\s*\(\s*5\s*\)|secretarial compliance|compliance certificate|loss of share certificates?|duplicate share|investor (grievance|complaints)|corporate governance|statement of deviation|certificate under|XBRL/i, 3]] },
  { id: "annual_report", label: "Annual Report", color: "#57534e", re: [[/annual report|business responsibility|\bBRSR\b/i, 4]] },
  { id: "others", label: "Others", color: "#a8a29e", re: [] },
];
export const CAT_BY_ID = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

export function classify(a) {
  const subj = a.subject || "";
  const det = a.detail || "";
  const scores = {};
  for (const c of CATEGORIES) {
    let s = 0;
    for (const [re, w] of c.re) {
      if (re.test(subj)) s += w * 3;
      if (det && re.test(det)) s += w;
    }
    if (s) scores[c.id] = s;
  }
  // Results announcements usually mention the board meeting too — prefer Results.
  if (scores.results && scores.board) scores.board = Math.min(scores.board, scores.results - 1);
  const ranked = Object.entries(scores).sort((x, y) => y[1] - x[1]);
  const category = ranked.length ? ranked[0][0] : "others";
  const top = ranked.length ? ranked[0][1] : 0;
  const tags = ranked.filter(([, s]) => s >= Math.max(3, top * 0.5)).map(([id]) => id).slice(0, 3);
  if (!tags.includes(category)) tags.unshift(category);
  return { category, tags };
}
