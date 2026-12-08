// First-page text extraction: digital text via pdf.js, OCR fallback via Tesseract.js.
// The PDF is only held in memory while reading; nothing is saved to disk.
import { loadScript, cleanText } from "./util.js";

export const LIBS = {
  pdfjs: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js",
  pdfjsWorker: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js",
  tesseract: "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js",
};

const MAX_TEXT = 3000; // characters kept per filing
let ocrWorker = null;

async function pdfjs() {
  if (!window.pdfjsLib) await loadScript(LIBS.pdfjs);
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.pdfjsWorker;
  return window.pdfjsLib;
}

async function getOcr() {
  if (ocrWorker) return ocrWorker;
  if (!window.Tesseract) await loadScript(LIBS.tesseract);
  ocrWorker = await window.Tesseract.createWorker("eng");
  return ocrWorker;
}
// One OCR job at a time (OCR is heavy, especially on phones).
let ocrChain = Promise.resolve();
function ocrLocked(canvas) {
  const job = ocrChain.then(async () => (await getOcr()).recognize(canvas));
  ocrChain = job.catch(() => {});
  return job;
}
export async function stopOcr() {
  if (ocrWorker) { try { await ocrWorker.terminate(); } catch {} ocrWorker = null; }
}

function itemsToText(items) {
  let out = "";
  let lastY = null;
  for (const it of items) {
    if (!("str" in it)) continue;
    const y = it.transform ? Math.round(it.transform[5]) : null;
    if (lastY != null && y != null && Math.abs(y - lastY) > 2 && !out.endsWith("\n")) out += "\n";
    out += it.str;
    if (it.hasEOL) out += "\n";
    else if (it.str && !it.str.endsWith(" ")) out += " ";
    lastY = y;
  }
  return out;
}

export function looksLikePdf(buf) {
  const b = new Uint8Array(buf.slice(0, 1024));
  const s = String.fromCharCode(...b);
  return s.includes("%PDF");
}

// Returns { text, method: "digital" | "ocr" | "none", pages }
export async function firstPageText(buf, { ocr = true, minChars = 60 } = {}) {
  const lib = await pdfjs();
  const pdf = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  try {
    const page = await pdf.getPage(1);
    const tc = await page.getTextContent();
    let text = cleanText(itemsToText(tc.items));
    let method = "digital";
    if (text.replace(/\s/g, "").length < minChars) {
      if (!ocr) return { text, method: text ? "digital" : "none", pages: pdf.numPages };
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(2.5, 2000 / Math.max(vp1.width, 1));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const res = await ocrLocked(canvas);
      text = cleanText(res?.data?.text || "");
      method = "ocr";
      canvas.width = canvas.height = 0;
    }
    return { text: text.slice(0, MAX_TEXT), method, pages: pdf.numPages };
  } finally {
    pdf.destroy();
  }
}
