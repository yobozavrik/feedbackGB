import { NextResponse } from "next/server";
import { authorizeStockStore } from "@/lib/stockAccess";
import { getLatestStoreSnapshot } from "@/lib/stockDaily";
import { buildStockPdf } from "@/lib/stockPdf";
import { getStockPdfFonts } from "@/lib/stockPdfFonts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/stock/daily/report?store_id=<id>
 * PDF of the latest stored 15:00 cut (not live data): everyone downloading it
 * gets the same numbers. Access as /api/stock/daily.
 */
export async function GET(req: Request) {
  const access = await authorizeStockStore(req);
  if (!access.ok) return access.response;

  let latest;
  try {
    latest = await getLatestStoreSnapshot(access.supabase, access.storeId);
  } catch {
    return NextResponse.json({ error: "db_error" }, { status: 500 });
  }
  if (!latest.snapshot || !latest.snapshot_date) {
    return NextResponse.json({ error: "no_snapshot" }, { status: 404 });
  }

  let pdf: Uint8Array;
  try {
    const fonts = getStockPdfFonts();
    pdf = await buildStockPdf(latest.snapshot, { storeName: access.storeName }, fonts.regular, fonts.bold);
  } catch {
    return NextResponse.json({ error: "pdf_failed" }, { status: 500 });
  }

  return new NextResponse(Buffer.from(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="zalyshky-${access.storeId}-${latest.snapshot_date}-1500.pdf"`,
      "Cache-Control": "no-store",
    },
  });
}
