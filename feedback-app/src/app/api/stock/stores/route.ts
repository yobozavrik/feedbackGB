import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { getSellerStores, isStockExcludedStore } from "@/lib/stock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/stock/stores
 * Stores whose stock the signed-in seller may view: home store + active
 * replacement permissions. Admins get the full store list. Stores excluded
 * from «Залишки» (STOCK_EXCLUDED_STORE_IDS) are left out; `excluded` counts
 * the seller's stores dropped that way so the UI can say why the list is empty.
 */
export async function GET() {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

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

  if (actor.role === "admin" || actor.role === "super_admin") {
    const { data, error } = await supabase.from("v_stores").select("id, name");
    if (error) return NextResponse.json({ error: "db_error" }, { status: 500 });
    const stores = (data ?? [])
      .filter((s: { id: number }) => !isStockExcludedStore(s.id))
      .map((s: { id: number; name: string }) => ({ id: s.id, name: s.name, kind: "home" as const }))
      .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "uk"));
    return NextResponse.json({ stores, excluded: 0 });
  }

  const all = await getSellerStores(supabase, session.uid);
  if (all == null) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const stores = all.filter((s) => !isStockExcludedStore(s.id));
  return NextResponse.json({ stores, excluded: all.length - stores.length });
}
