import { NextResponse } from "next/server";
import { authorizeStockStore } from "@/lib/stockAccess";
import { getLatestStoreSnapshot, kyivParts } from "@/lib/stockDaily";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/stock/daily?store_id=<id>
 * The latest official 15:00 cut of a store the caller may see (seller: home or
 * active replacement; admin: any). `latest_*` describes the newest row of any
 * status so the UI can say «today's cut failed, showing <date>».
 */
export async function GET(req: Request) {
  const access = await authorizeStockStore(req);
  if (!access.ok) return access.response;

  try {
    const latest = await getLatestStoreSnapshot(access.supabase, access.storeId);
    const kyiv = kyivParts(new Date());
    return NextResponse.json({ ...latest, today: kyiv.date, kyiv_hour: kyiv.hour });
  } catch {
    return NextResponse.json({ error: "db_error" }, { status: 500 });
  }
}
