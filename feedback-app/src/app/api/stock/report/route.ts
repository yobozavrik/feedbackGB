import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { getPosterToken } from "@/lib/poster";
import { buildStoreStockSnapshot, getSellerStores } from "@/lib/stock";
import { buildStockPdf } from "@/lib/stockPdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Fonts live in /public/fonts and are fetched once per warm instance.
let fontCache: { regular: Uint8Array; bold: Uint8Array } | null = null;

async function loadFonts(origin: string): Promise<{ regular: Uint8Array; bold: Uint8Array }> {
  if (fontCache) return fontCache;
  const [reg, bold] = await Promise.all([
    fetch(`${origin}/fonts/DejaVuSans.ttf`, { cache: "force-cache" }),
    fetch(`${origin}/fonts/DejaVuSans-Bold.ttf`, { cache: "force-cache" }),
  ]);
  if (!reg.ok || !bold.ok) throw new Error("font_fetch_failed");
  fontCache = {
    regular: new Uint8Array(await reg.arrayBuffer()),
    bold: new Uint8Array(await bold.arrayBuffer()),
  };
  return fontCache;
}

/**
 * GET /api/stock/report?store_id=<id>
 * PDF of the store's current stock, grouped by category (шт/кг). Access is
 * enforced exactly like /api/stock/snapshot: a seller only for a store they are
 * attached to; an admin for any store.
 */
export async function GET(req: Request) {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const storeId = Number(new URL(req.url).searchParams.get("store_id"));
  if (!Number.isInteger(storeId) || storeId <= 0) {
    return NextResponse.json({ error: "invalid_store" }, { status: 400 });
  }

  const supabase = getServerSupabase();
  if (!supabase) return NextResponse.json({ error: "db_error" }, { status: 503 });

  const isAdmin = session.role === "admin" || session.role === "super_admin";
  let storeName = `Магазин ${storeId}`;
  if (isAdmin) {
    const { data } = await supabase.from("v_stores").select("name").eq("id", storeId).maybeSingle();
    if (data?.name) storeName = data.name as string;
  } else {
    const stores = await getSellerStores(supabase, session.uid);
    if (stores == null) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const match = stores.find((s) => s.id === storeId);
    if (!match) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    storeName = match.name;
  }

  const token = getPosterToken();
  if (!token) return NextResponse.json({ error: "poster_not_configured" }, { status: 503 });

  const snapshot = await buildStoreStockSnapshot(storeId, token);
  if (snapshot.status === "poster_unavailable") {
    return NextResponse.json({ error: "poster_unavailable" }, { status: 502 });
  }

  const proto = req.headers.get("x-forwarded-proto") ?? "https";
  const host = req.headers.get("host");
  const origin = host ? `${proto}://${host}` : new URL(req.url).origin;

  let pdf: Uint8Array;
  try {
    const fonts = await loadFonts(origin);
    pdf = await buildStockPdf(snapshot, { storeName }, fonts.regular, fonts.bold);
  } catch {
    return NextResponse.json({ error: "pdf_failed" }, { status: 500 });
  }

  const dateTag = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date());
  const asciiName = `zalyshky-${storeId}-${dateTag}.pdf`;

  return new NextResponse(Buffer.from(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${asciiName}"`,
      "Cache-Control": "no-store",
    },
  });
}
