// PDF and Office files found on the web, as text. The reading is in doc-text.cjs; pdf.js is only loaded for a PDF.

import docText from './doc-text.cjs';

const PDFJS = new URL('../vendor/pdfjs-6.5.438/', import.meta.url);
let pdfReader = null;

/** pdf.js warns when it loads that it cannot draw pages here. Nothing is drawn, so only that is left out. */
async function withoutDrawingWarnings(load) {
  const { warn } = console;
  console.warn = (...said) => { if (!/^Warning: Cannot (load "@napi-rs\/canvas"|polyfill)/.test(String(said[0]))) warn.apply(console, said); };
  try { return await load(); } finally { console.warn = warn; }
}

function loadPdfReader() {
  pdfReader ??= withoutDrawingWarnings(() => import(new URL('pdf.min.mjs', PDFJS).href)).then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', PDFJS).href;
    return pdfjs;
  });
  return pdfReader;
}

/** The text of the document `name`: { text, pages? }. Throws an error that says why when it cannot be read. */
export async function readDocument(name, bytes) {
  return docText.extract(name, new Uint8Array(bytes), { pdfjs: /\.pdf$/i.test(name) ? await loadPdfReader() : null });
}
