import { DEJAVU_BOLD_B64, DEJAVU_REGULAR_B64 } from "@/lib/fonts/dejavu";

// Fonts are embedded as base64 (DejaVu subset, Cyrillic) so PDF generation
// needs no network, filesystem or output-file tracing on serverless.
let fontCache: { regular: Uint8Array; bold: Uint8Array } | null = null;

export function getStockPdfFonts(): { regular: Uint8Array; bold: Uint8Array } {
  if (!fontCache) {
    fontCache = {
      regular: new Uint8Array(Buffer.from(DEJAVU_REGULAR_B64, "base64")),
      bold: new Uint8Array(Buffer.from(DEJAVU_BOLD_B64, "base64")),
    };
  }
  return fontCache;
}
