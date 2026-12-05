import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { getPosterToken } from "@/lib/poster";
import { buildStoreStockSnapshot, getSellerStores, isStockExcludedStore } from "@/lib/stock";
import { isStockLiveEnabled } from "@/lib/stockAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/stock/snapshot?store_id=<id>
 * Live stock snapshot for one store, finished products grouped by category in
 * pieces/kilograms. Access is enforced: a seller may only read a store they are
 * attached to (home or active replacement); admins may read any store.
 */
export async function GET(req: Request) {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  // Parked behind a stub: the official cut is the 15:00 snapshot (/api/stock/daily).
  if (!isStockLiveEnabled()) return NextResponse.json({ error: "live_disabled" }, { status: 404 });

  const storeId = Number(new URL(req.url).searchParams.get("store_id"));
  if (!Number.isInteger(storeId) || storeId <= 0) {
    return NextResponse.json({ error: "invalid_store" }, { status: 400 });
  }
  if (isStockExcludedStore(storeId)) {
    return NextResponse.json({ error: "store_excluded" }, { status: 404 });
  }

  const supabase = getServerSupabase();
  if (!supabase) return NextResponse.json({ error: "db_error" }, { status: 503 });

  // Re-check role/is_active from the DB — the signed session can be stale.
  const { data: actor, error: actorError } = await supabase
    .from("users")
    .select("role, is_active")
    .eq("id", session.uid)
    .maybeSingle();
  if (actorError || !actor || !actor.is_active) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const isAdmin = actor.role === "admin" || actor.role === "super_admin";
  if (!isAdmin) {
    const stores = await getSellerStores(supabase, session.uid);
    if (stores == null) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    if (!stores.some((s) => s.id === storeId)) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
  }

  const token = getPosterToken();
  if (!token) return NextResponse.json({ error: "poster_not_configured" }, { status: 503 });

  const snapshot = await buildStoreStockSnapshot(storeId, token);
  if (snapshot.status === "poster_unavailable") {
    return NextResponse.json({ error: "poster_unavailable", snapshot }, { status: 502 });
  }
  return NextResponse.json({ snapshot });
}
