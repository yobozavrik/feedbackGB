import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { StoreStockSnapshot } from "./stock";

const PAGE_W = 595.28; // A4 portrait
const PAGE_H = 841.89;
const MARGIN = 40;
const RIGHT = PAGE_W - MARGIN;
const LINE = 18;

const INK = rgb(0.11, 0.14, 0.24);
const MUTED = rgb(0.45, 0.46, 0.52);
const RULE = rgb(0.86, 0.88, 0.93);

/**
 * Keeps only glyphs DejaVu can encode (latin, latin-ext, cyrillic, common
 * punctuation/currency). Emoji and other symbols are dropped so pdf-lib never
 * throws on an unencodable character.
 */
function sanitize(text: string): string {
  return (text ?? "")
    .replace(
      /[^\t -~ -ɏЀ-ӿ‐-‧‰-⁞₠-₿№]/g,
      "",
    )
    .trim();
}

function fmtQty(q: number): string {
  if (!Number.isFinite(q)) return "0";
  if (Number.isInteger(q)) return String(q);
  return q.toFixed(3).replace(/\.?0+$/, "");
}

function fmtKyiv(iso: string): string {
  try {
    return new Intl.DateTimeFormat("uk-UA", {
      timeZone: "Europe/Kyiv",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

export interface StockPdfMeta {
  storeName: string;
  authorName?: string | null;
}

/**
 * Renders a store stock snapshot to a PDF (A4), grouped by category, in шт/кг.
 * Fonts are passed in (DejaVu, Cyrillic-capable) so this stays environment-free.
 */
export async function buildStockPdf(
  snapshot: StoreStockSnapshot,
  meta: StockPdfMeta,
  fontRegular: Uint8Array,
  fontBold: Uint8Array,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fontRegular, { subset: true });
  const bold = await doc.embedFont(fontBold, { subset: true });

  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN + 24) {
      drawFooter(page, font, doc.getPageCount());
      page = doc.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - MARGIN;
    }
  };

  const text = (
    t: string,
    x: number,
    size: number,
    f: PDFFont,
    color = INK,
    align: "left" | "right" = "left",
  ) => {
    const s = sanitize(t);
    const drawX = align === "right" ? x - f.widthOfTextAtSize(s, size) : x;
    page.drawText(s, { x: drawX, y, size, font: f, color });
  };

  // Header
  text(`Залишки — ${meta.storeName}`, MARGIN, 16, bold);
  y -= LINE;
  const sub = `Зріз: ${fmtKyiv(snapshot.taken_at)} (Київ) · Poster · ${snapshot.total_in_stock} у наявності з ${snapshot.total_items}`;
  text(sub, MARGIN, 10, font, MUTED);
  y -= 10;
  if (meta.authorName) {
    y -= 12;
    text(`Сформувала: ${meta.authorName}`, MARGIN, 10, font, MUTED);
  }
  y -= 10;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: RIGHT, y }, thickness: 1, color: RULE });
  y -= LINE;

  if (snapshot.status === "storage_unmapped") {
    text("Для цього магазину не підтверджено склад у Poster.", MARGIN, 12, font);
    return doc.save();
  }

  for (const cat of snapshot.categories) {
    ensureSpace(LINE * 2);
    text(cat.category_name.toUpperCase(), MARGIN, 11, bold, rgb(0.33, 0.28, 0.5));
    y -= 6;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: RIGHT, y }, thickness: 0.6, color: RULE });
    y -= 14;

    for (const item of cat.items) {
      ensureSpace(LINE);
      const inStock = item.quantity > 0;
      text(item.name, MARGIN, 11, font, inStock ? INK : MUTED);
      text(
        `${fmtQty(item.quantity)} ${item.unit ?? ""}`.trim(),
        RIGHT,
        11,
        bold,
        inStock ? INK : MUTED,
        "right",
      );
      y -= LINE - 3;
    }
    y -= 10;
  }

  if (snapshot.categories.length === 0) {
    text("Немає товарів для відображення.", MARGIN, 12, font, MUTED);
  }

  drawFooter(page, font, doc.getPageCount());
  return doc.save();
}

function drawFooter(page: PDFPage, font: PDFFont, pageNo: number) {
  page.drawText(sanitize(`стор. ${pageNo} · Галя Балувана`), {
    x: MARGIN,
    y: MARGIN - 12,
    size: 9,
    font,
    color: MUTED,
  });
}
