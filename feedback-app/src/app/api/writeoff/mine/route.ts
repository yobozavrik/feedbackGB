import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { loadWriteoffActor } from "@/lib/writeoffAccess";
import {
  ACT_COLUMNS,
  isMissingTable,
  normalizeAct,
  signedPhotoUrls,
  WRITEOFF_TABLE,
} from "@/lib/writeoffRuntime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAYS = 30;

/**
 * GET /api/writeoff/mine — «Мої акти»: acts created by this account in the
 * last 30 days, newest first, with 10-minute signed thumbnail URLs.
 */
export async function GET() {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const db = getServerSupabase();
  if (!db) return NextResponse.json({ error: "db_error" }, { status: 503 });
  const actor = await loadWriteoffActor(db, session.uid);
  if (!actor) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const since = new Date(Date.now() - DAYS * 24 * 3600 * 1000).toISOString();
  const { data, error } = await db
    .from(WRITEOFF_TABLE)
    .select(ACT_COLUMNS)
    .eq("created_by", session.uid)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    const missing = isMissingTable(error);
    return NextResponse.json({ error: missing ? "not_installed" : "db_error" }, { status: missing ? 503 : 500 });
  }
  const acts = (data ?? []).map(normalizeAct);

  // Names for stores the seller may have lost access to since.
  const names = new Map(actor.stores.map((s) => [s.id, s.name]));
  const unknown = [...new Set(acts.map((a) => a.store_id).filter((id) => !names.has(id)))];
  if (unknown.length) {
    const { data: extra } = await db.from("v_stores").select("id, name").in("id", unknown);
    for (const s of (extra ?? []) as Array<{ id: number; name: string }>) names.set(Number(s.id), s.name);
  }
  const photos = await signedPhotoUrls(db, acts);

  return NextResponse.json({
    acts: acts.map((a) => ({
      act_id: a.id,
      act_code: a.act_code,
      store_id: a.store_id,
      store_name: names.get(a.store_id) ?? `Магазин ${a.store_id}`,
      status: a.status,
      dry_run: a.dry_run,
      moving_id: a.poster_moving_id,
      total_qty: a.total_qty,
      over_stock_count: a.over_stock_count,
      lines: a.lines.map((l) => ({
        name: l.name,
        num: l.num,
        category: l.category,
        left_before: l.left_before,
        over_stock: l.over_stock,
      })),
      photo_url: photos.get(a.id) ?? null,
      photo_deleted: !!a.photo_deleted_at,
      can_retry: (a.status === "failed" || a.status === "uncertain") && a.last_error !== "photo_upload_failed",
      photo_missing: a.status === "failed" && a.last_error === "photo_upload_failed",
      can_cancel: a.status === "failed",
      created_at: a.created_at,
    })),
  });
}
