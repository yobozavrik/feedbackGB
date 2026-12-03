import { NextResponse } from "next/server";
import { adminUtilityContext } from "@/lib/admin/utilityAccess";
import { kyivWallTimeToIso } from "@/lib/scheduleTime";
import {
  nextDay,
  parseRange,
  summarizeBreadActs,
  type BreadActRow,
} from "@/lib/admin/breadWriteoffs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIMIT = 1000;
const BUCKET = "bread-writeoff-photos";

/**
 * GET /api/admin/bread-writeoffs?from=YYYY-MM-DD&to=YYYY-MM-DD[&store_id=N][&over_only=1]
 * Bread write-off acts for a Kyiv date range with KPIs, per-product totals
 * and 10-minute signed photo URLs. Admins only (role re-read from the DB).
 */
export async function GET(req: Request) {
  const context = await adminUtilityContext();
  if ("error" in context) {
    return NextResponse.json({ error: context.error }, { status: context.status ?? 500 });
  }
  const { db } = context;
  const params = new URL(req.url).searchParams;
  const range = parseRange(params.get("from"), params.get("to"));
  if (!range) return NextResponse.json({ error: "invalid_range" }, { status: 400 });
  const rawStore = params.get("store_id");
  const storeId = rawStore ? Number(rawStore) : null;
  if (storeId != null && (!Number.isInteger(storeId) || storeId <= 0)) {
    return NextResponse.json({ error: "invalid_store" }, { status: 400 });
  }
  const overOnly = params.get("over_only") === "1";

  let query = db
    .from("bread_writeoffs")
    .select(
      "id, act_code, store_id, created_by, source, status, dry_run, poster_moving_id, lines, total_qty, over_stock_count, photo_path, photo_deleted_at, tg_notified_at, last_error, created_at",
      { count: "exact" },
    )
    .gte("created_at", kyivWallTimeToIso(range.from, "00:00"))
    .lt("created_at", kyivWallTimeToIso(nextDay(range.to), "00:00"))
    .order("created_at", { ascending: false })
    .limit(LIMIT);
  if (storeId != null) query = query.eq("store_id", storeId);
  if (overOnly) query = query.gt("over_stock_count", 0);

  const [actsResult, storesResult] = await Promise.all([
    query,
    db.from("v_stores").select("id, name").order("name").limit(1000),
  ]);
  if (actsResult.error) {
    const code = actsResult.error.code;
    if (code === "42P01" || code === "PGRST205") {
      return NextResponse.json({ error: "not_installed" }, { status: 503 });
    }
    return NextResponse.json({ error: "query_failed" }, { status: 500 });
  }
  if ((actsResult.count ?? 0) > (actsResult.data?.length ?? 0)) {
    return NextResponse.json({ error: "too_many_rows", limit: LIMIT }, { status: 507 });
  }
  if (storesResult.error) return NextResponse.json({ error: "query_failed" }, { status: 500 });

  type Raw = {
    id: string; act_code: string; store_id: number; created_by: string; source: BreadActRow["source"];
    status: BreadActRow["status"]; dry_run: boolean; poster_moving_id: number | null; lines: BreadActRow["lines"];
    total_qty: number; over_stock_count: number; photo_path: string; photo_deleted_at: string | null;
    tg_notified_at: string | null; last_error: string | null; created_at: string;
  };
  const raw = (actsResult.data ?? []) as Raw[];
  const storeNames = new Map<number, string>(
    ((storesResult.data ?? []) as Array<{ id: number; name: string }>).map((s) => [Number(s.id), s.name]),
  );

  const authorIds = [...new Set(raw.map((r) => r.created_by))];
  const authors = new Map<string, string>();
  if (authorIds.length) {
    const { data } = await db.from("users").select("id, full_name").in("id", authorIds);
    for (const u of (data ?? []) as Array<{ id: string; full_name: string | null }>) {
      if (u.full_name) authors.set(u.id, u.full_name);
    }
  }

  const live = raw.filter((r) => !r.photo_deleted_at && r.photo_path);
  const photoUrls = new Map<string, string>();
  for (let i = 0; i < live.length; i += 100) {
    const chunk = live.slice(i, i + 100);
    const { data } = await db.storage.from(BUCKET).createSignedUrls(chunk.map((r) => r.photo_path), 600);
    (data ?? []).forEach((item: { signedUrl?: string | null }, j: number) => {
      if (item?.signedUrl) photoUrls.set(chunk[j].id, item.signedUrl);
    });
  }

  const rows: BreadActRow[] = raw.map((r) => ({
    id: r.id,
    act_code: r.act_code,
    store_id: Number(r.store_id),
    store_name: storeNames.get(Number(r.store_id)) ?? `Магазин ${r.store_id}`,
    author_name: authors.get(r.created_by) ?? null,
    source: r.source,
    status: r.status,
    dry_run: !!r.dry_run,
    poster_moving_id: r.poster_moving_id == null ? null : Number(r.poster_moving_id),
    lines: Array.isArray(r.lines) ? r.lines : [],
    total_qty: Number(r.total_qty),
    over_stock_count: Number(r.over_stock_count ?? 0),
    photo_url: photoUrls.get(r.id) ?? null,
    photo_deleted: !!r.photo_deleted_at,
    tg_notified: !!r.tg_notified_at,
    last_error: r.last_error,
    created_at: r.created_at,
  }));

  return NextResponse.json({
    range,
    rows,
    summary: summarizeBreadActs(rows),
    stores: [...storeNames.entries()].map(([id, name]) => ({ id, name })),
  });
}
