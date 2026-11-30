import { NextResponse } from "next/server";
import { checkCronAuth } from "@/lib/cronAuth";
import { getKyivClock } from "@/lib/dailyReport";
import { getServerSupabase } from "@/lib/supabase";
import { getPosterToken } from "@/lib/poster";
import { buildStoreStockSnapshot, loadPosterCatalog } from "@/lib/stock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SNAPSHOT_HOUR_KYIV = 15;
const CONCURRENCY = 4;

/**
 * GET /api/cron/stock-snapshot
 * Vercel Cron entrypoint. At 15:00 Kyiv builds a per-store snapshot of finished
 * product leftovers and persists it (feedbackgb.stock_snapshots). Scheduled at
 * two UTC times (12:00 and 13:00) so EET/EEST both hit Kyiv 15; the off-DST run
 * exits early via the hour gate.
 */
export async function GET(req: Request) {
  const auth = checkCronAuth(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const force = new URL(req.url).searchParams.get("force") === "1";
  const kyiv = getKyivClock();
  if (!force && kyiv.hour !== SNAPSHOT_HOUR_KYIV) {
    return NextResponse.json({ ok: true, skipped: true, reason: `kyiv_hour=${kyiv.hour}` });
  }

  const token = getPosterToken();
  if (!token) return NextResponse.json({ error: "poster_not_configured" }, { status: 503 });

  const supabase = getServerSupabase();
  if (!supabase) return NextResponse.json({ error: "db_error" }, { status: 503 });

  const { data: stores, error: storesError } = await supabase.from("v_stores").select("id");
  if (storesError) return NextResponse.json({ error: "db_error" }, { status: 500 });
  const storeIds = (stores ?? [])
    .map((s: { id: number }) => Number(s.id))
    .filter((id: number) => Number.isInteger(id) && id > 0);

  let catalog;
  try {
    catalog = await loadPosterCatalog(token);
  } catch {
    return NextResponse.json({ error: "poster_unavailable" }, { status: 502 });
  }

  const snapshotDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date());
  const result = { stores: storeIds.length, ok_stores: 0, unmapped: 0, failed: 0 };

  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, storeIds.length) }, async () => {
      while (next < storeIds.length) {
        const storeId = storeIds[next++];
        try {
          const snap = await buildStoreStockSnapshot(storeId, token, catalog);
          const lines = snap.categories.flatMap((cat) =>
            cat.items.map((item) => ({
              product_id: item.product_id,
              product_name: item.name,
              category_id: cat.category_id,
              category_name: cat.category_name,
              unit: item.unit,
              quantity: item.quantity,
            })),
          );
          const { error } = await supabase.rpc("replace_stock_snapshot", {
            p_store_id: storeId,
            p_storage_id: snap.storage_id,
            p_snapshot_date: snapshotDate,
            p_taken_at: snap.taken_at,
            p_source: "cron_15",
            p_status: snap.status,
            p_lines: lines,
          });
          if (error) {
            result.failed += 1;
          } else if (snap.status === "ok") {
            result.ok_stores += 1;
          } else if (snap.status === "storage_unmapped") {
            result.unmapped += 1;
          } else {
            result.failed += 1;
          }
        } catch {
          result.failed += 1;
        }
      }
    }),
  );

  return NextResponse.json({ ok: true, date: snapshotDate, ...result });
}
