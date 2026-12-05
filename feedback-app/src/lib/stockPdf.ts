import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { StoreStockSnapshot } from "./stock";

const PAGE_W = 595.28; // A4 portrait
const PAGE_H = 841.89;
const MARGIN = 40;
const RIGHT = PAGE_W - MARGIN;
const CONTENT_W = PAGE_W - MARGIN * 2;

const BAND_H = 76;
const CAT_H = 24;
const ROW_H = 17;

// Palette (brand lavender).
const BRAND = rgb(0.541, 0.361, 0.965);
const BRAND_SOFT = rgb(0.953, 0.933, 0.992);
const WHITE = rgb(1, 1, 1);
const INK = rgb(0.11, 0.14, 0.24);
const MUTED = rgb(0.45, 0.46, 0.52);
const ZEBRA = rgb(0.968, 0.972, 0.984);
const RULE = rgb(0.86, 0.88, 0.93);
// Negative leftovers: the app's danger / danger-soft (#BA1A1A on #FDE8E8) — a calm red, not alarm red.
const NEG_INK = rgb(0.729, 0.102, 0.102);
const NEG_BG = rgb(0.992, 0.91, 0.91);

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
  // Ukrainian decimal comma: 1.25 → «1,25».
  return q.toFixed(3).replace(/\.?0+$/, "").replace(".", ",");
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

/** Truncates a label to fit a max pixel width, adding an ellipsis. */
function fit(text: string, font: PDFFont, size: number, maxW: number): string {
  let s = sanitize(text);
  if (font.widthOfTextAtSize(s, size) <= maxW) return s;
  while (s.length > 1 && font.widthOfTextAtSize(s + "…", size) > maxW) s = s.slice(0, -1);
  return s + "…";
}

export interface StockPdfMeta {
  storeName: string;
  authorName?: string | null;
}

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

  const storeName = sanitize(meta.storeName);
  const sub = `Зріз: ${fmtKyiv(snapshot.taken_at)} (Київ) · джерело Poster`;

  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = 0;

  const drawBand = (continuation: boolean) => {
    page.drawRectangle({ x: 0, y: PAGE_H - BAND_H, width: PAGE_W, height: BAND_H, color: BRAND });
    page.drawText(fit(`Залишки — ${storeName}${continuation ? " (продовження)" : ""}`, bold, 18, CONTENT_W), {
      x: MARGIN,
      y: PAGE_H - 34,
      size: 18,
      font: bold,
      color: WHITE,
    });
    page.drawText(sanitize(sub), { x: MARGIN, y: PAGE_H - 54, size: 10, font, color: rgb(0.93, 0.9, 1) });
    const right = `${snapshot.total_in_stock} у наявності / ${snapshot.total_items}`;
    page.drawText(sanitize(right), {
      x: RIGHT - font.widthOfTextAtSize(sanitize(right), 10),
      y: PAGE_H - 54,
      size: 10,
      font,
      color: rgb(0.93, 0.9, 1),
    });
    y = PAGE_H - BAND_H - 20;
  };

  const footer = () => {
    page.drawLine({ start: { x: MARGIN, y: 34 }, end: { x: RIGHT, y: 34 }, thickness: 0.6, color: RULE });
    page.drawText(sanitize("Галя Балувана"), { x: MARGIN, y: 22, size: 8.5, font, color: MUTED });
    const pn = `стор. ${doc.getPageCount()}`;
    page.drawText(pn, { x: RIGHT - font.widthOfTextAtSize(pn, 8.5), y: 22, size: 8.5, font, color: MUTED });
  };

  const newPage = (continuation: boolean) => {
    footer();
    page = doc.addPage([PAGE_W, PAGE_H]);
    drawBand(continuation);
  };

  drawBand(false);

  if (meta.authorName) {
    page.drawText(fit(`Сформувала: ${meta.authorName}`, font, 10, CONTENT_W), {
      x: MARGIN,
      y,
      size: 10,
      font,
      color: MUTED,
    });
    y -= 18;
  }

  if (snapshot.status === "storage_unmapped") {
    page.drawText(sanitize("Для цього магазину не підтверджено склад у Poster."), {
      x: MARGIN,
      y,
      size: 12,
      font,
      color: INK,
    });
    footer();
    return doc.save();
  }

  const negativeCount = snapshot.categories.reduce(
    (n, c) => n + c.items.filter((i) => i.quantity < 0).length,
    0,
  );
  if (negativeCount > 0) {
    const note = `Від’ємні залишки: ${negativeCount} — виділено червоним`;
    page.drawRectangle({ x: MARGIN, y: y - 6, width: CONTENT_W, height: 20, color: NEG_BG });
    page.drawText(fit(note, font, 10, CONTENT_W - 20), { x: MARGIN + 10, y, size: 10, font, color: NEG_INK });
    y -= 28;
  }

  for (const cat of snapshot.categories) {
    if (y - (CAT_H + ROW_H) < 48) newPage(true);

    // Category bar
    page.drawRectangle({ x: MARGIN, y: y - CAT_H + 6, width: CONTENT_W, height: CAT_H, color: BRAND_SOFT });
    page.drawText(fit(cat.category_name, bold, 11, CONTENT_W - 120), {
      x: MARGIN + 10,
      y: y - CAT_H + 13,
      size: 11,
      font: bold,
      color: rgb(0.33, 0.24, 0.55),
    });
    const inCat = cat.items.filter((i) => i.quantity > 0).length;
    const badge = `${inCat} / ${cat.items.length}`;
    page.drawText(badge, {
      x: RIGHT - 10 - font.widthOfTextAtSize(badge, 9),
      y: y - CAT_H + 13,
      size: 9,
      font,
      color: MUTED,
    });
    y -= CAT_H + 4;

    cat.items.forEach((item, idx) => {
      if (y - ROW_H < 44) newPage(true);
      const negative = item.quantity < 0;
      if (negative) {
        page.drawRectangle({ x: MARGIN, y: y - 5, width: CONTENT_W, height: ROW_H, color: NEG_BG });
      } else if (idx % 2 === 1) {
        page.drawRectangle({ x: MARGIN, y: y - 5, width: CONTENT_W, height: ROW_H, color: ZEBRA });
      }
      const inStock = item.quantity > 0;
      const ink = negative ? NEG_INK : inStock ? INK : MUTED;
      page.drawText(fit(item.name, font, 10.5, CONTENT_W - 110), {
        x: MARGIN + 10,
        y,
        size: 10.5,
        font,
        color: ink,
      });
      const qty = `${fmtQty(item.quantity)} ${item.unit ?? ""}`.trim();
      page.drawText(sanitize(qty), {
        x: RIGHT - 10 - bold.widthOfTextAtSize(sanitize(qty), 10.5),
        y,
        size: 10.5,
        font: bold,
        color: ink,
      });
      y -= ROW_H;
    });
    y -= 10;
  }

  if (snapshot.categories.length === 0) {
    page.drawText(sanitize("Немає товарів для відображення."), { x: MARGIN, y, size: 12, font, color: MUTED });
  }

  footer();
  return doc.save();
}
