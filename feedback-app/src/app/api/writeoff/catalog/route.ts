import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { getPosterToken } from "@/lib/poster";
import { getWriteoffCatalog } from "@/lib/writeoff";
import {
  checkLinesInStorage,
  checkStoreChain,
  loadChainData,
  loadStorageIngredients,
  type ChainError,
  type StorageIngredient,
} from "@/lib/writeoffChecks";
import { loadWriteoffActor } from "@/lib/writeoffAccess";
import { kyivDayStart, kyivMovingDate, readRoute, type RouteMove } from "@/lib/writeoffService";
import { buildWriteoffDeps, isMissingTable, WRITEOFF_TABLE } from "@/lib/writeoffRuntime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/writeoff/catalog?store_id=<id>
 * Write-off catalog (categories 36/38). With `store_id` (which the caller may
 * use) every item also gets `left` — the current Poster leftover on that
 * store's storage — and `today` lists acts of that store since 00:00 Kyiv.
 * The store is run through the same verification chain as an act (spot →
 * storage → «Списання ХЛІБА»): `left_status` = "chain_error" with
 * `chain_error` = the failed link, or "poster_unavailable". Each item gets
 * `blocked` when its ingredient is not on the store storage in pieces, so
 * the form never offers what the server would refuse.
 */
export async function GET(req: Request) {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const token = getPosterToken();
  if (!token) return NextResponse.json({ error: "poster_not_configured" }, { status: 503 });

  let categories;
  try {
    categories = await getWriteoffCatalog(token);
  } catch {
    return NextResponse.json({ error: "poster_unavailable" }, { status: 502 });
  }

  const rawStore = new URL(req.url).searchParams.get("store_id");
  if (rawStore == null) return NextResponse.json({ categories });

  const storeId = Number(rawStore);
  if (!Number.isInteger(storeId) || storeId <= 0) {
    return NextResponse.json({ error: "invalid_store" }, { status: 400 });
  }
  const db = getServerSupabase();
  if (!db) return NextResponse.json({ error: "db_error" }, { status: 503 });
  const actor = await loadWriteoffActor(db, session.uid);
  const store = actor?.stores.find((s) => s.id === storeId);
  if (!actor || !store) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  // Verification chain + store storage ingredients (never blocks the screen;
  // the form shows why proceeding is impossible).
  let leftStatus: "ok" | "chain_error" | "poster_unavailable" = "ok";
  let chainError: ChainError | null = null;
  let ingredients: Map<number, StorageIngredient> | null = null;
  // Movings store → «Списання ХЛІБА» already in Poster today (by hand or from
  // the app): the form stops before anything is filled in (null = unknown).
  let routeToday: RouteMove[] | null = null;
  try {
    const chain = checkStoreChain(await loadChainData(token), store);
    if (!chain.ok) {
      leftStatus = "chain_error";
      chainError = chain.error;
    } else {
      ingredients = await loadStorageIngredients(chain.fromStorage, token);
      routeToday = await readRoute(
        { moving_date: kyivMovingDate(new Date()), from_storage_id: chain.fromStorage, to_storage_id: chain.toStorage, lines: [] },
        buildWriteoffDeps(db, token, store.name).poster,
      );
    }
  } catch {
    leftStatus = "poster_unavailable";
  }

  // Acts of this store today (warning before the second act of the day).
  let todayStatus: "ok" | "not_installed" | "db_error" = "ok";
  let today: Array<{ created_at: string; total_qty: number; status: string }> = [];
  const { data, error } = await db
    .from(WRITEOFF_TABLE)
    .select("created_at, total_qty, status")
    .eq("store_id", storeId)
    .in("status", ["posted", "posting", "uncertain"])
    .gte("created_at", kyivDayStart(new Date()).toISOString())
    .order("created_at", { ascending: true })
    .limit(50);
  if (error) todayStatus = isMissingTable(error) ? "not_installed" : "db_error";
  else today = (data ?? []).map((r: { created_at: string; total_qty: number; status: string }) => ({
    created_at: r.created_at,
    total_qty: Number(r.total_qty),
    status: r.status,
  }));

  const withLeft = categories.map((c) => ({
    ...c,
    items: c.items.map((it) => {
      if (!ingredients) return { ...it, left: null, blocked: null };
      const check = checkLinesInStorage([{ ...it, num: 1 }], ingredients);
      return {
        ...it,
        left: ingredients.get(it.ingredient_id)?.left ?? 0,
        blocked: check.ok ? null : check.error,
      };
    }),
  }));

  return NextResponse.json({
    categories: withLeft,
    left_status: leftStatus,
    chain_error: chainError,
    today,
    today_status: todayStatus,
    route_today: routeToday?.map((m) => ({ moving_id: m.moving_id, time: m.date.slice(11, 16), qty: m.qty, act_code: m.act_code })) ?? null,
    can_confirm_second: actor.isAdmin,
  });
}
