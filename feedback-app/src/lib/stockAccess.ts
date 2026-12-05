import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { getSellerStores, isStockExcludedStore } from "@/lib/stock";

type Supabase = NonNullable<ReturnType<typeof getServerSupabase>>;

export type StockStoreAccess =
  | { ok: true; storeId: number; storeName: string; isAdmin: boolean; supabase: Supabase }
  | { ok: false; response: NextResponse };

const deny = (error: string, status: number): StockStoreAccess => ({
  ok: false,
  response: NextResponse.json({ error }, { status }),
});

/**
 * Shared access gate for /api/stock/* reads of one store (`?store_id=`):
 * a seller only for a store they are attached to (home or active
 * replacement), an admin for any store. Role and is_active are re-read from
 * the DB because the signed session can be stale.
 */
export async function authorizeStockStore(req: Request): Promise<StockStoreAccess> {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return deny("unauthenticated", 401);

  const storeId = Number(new URL(req.url).searchParams.get("store_id"));
  if (!Number.isInteger(storeId) || storeId <= 0) return deny("invalid_store", 400);
  if (isStockExcludedStore(storeId)) return deny("store_excluded", 404);

  const supabase = getServerSupabase();
  if (!supabase) return deny("db_error", 503);

  const { data: actor, error: actorError } = await supabase
    .from("users")
    .select("role, is_active")
    .eq("id", session.uid)
    .maybeSingle();
  if (actorError || !actor || !actor.is_active) return deny("forbidden", 403);

  const isAdmin = actor.role === "admin" || actor.role === "super_admin";
  if (isAdmin) {
    const { data } = await supabase.from("v_stores").select("name").eq("id", storeId).maybeSingle();
    return { ok: true, storeId, storeName: (data?.name as string) ?? `Магазин ${storeId}`, isAdmin, supabase };
  }

  const stores = await getSellerStores(supabase, session.uid);
  const match = stores?.find((s) => s.id === storeId);
  if (!match) return deny("forbidden", 403);
  return { ok: true, storeId, storeName: match.name, isAdmin, supabase };
}

/**
 * «Живі» залишки (read Poster on demand) are parked behind a stub since the
 * 15:00 daily snapshot became the official cut. The code stays; set
 * STOCK_LIVE_ENABLED=1 to bring it back.
 */
export function isStockLiveEnabled(): boolean {
  return process.env.STOCK_LIVE_ENABLED === "1";
}
