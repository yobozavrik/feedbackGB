import { NextResponse } from "next/server";
import { checkCronAuthAny } from "@/lib/cronAuth";
import { getServerSupabase } from "@/lib/supabase";
import { getPosterToken } from "@/lib/poster";
import {
  FINAL_RUN_MINUTE,
  RUN_WINDOW_MINUTES,
  SNAPSHOT_HOUR_KYIV,
  kyivParts,
  runStockDaily,
  supabaseStockDailyRepo,
} from "@/lib/stockDaily";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A GET route that never touches cookies()/headers() is "static" to Next 14:
// force-dynamic alone still lets the Data Cache keep every GET fetch, so the
// Supabase reads below (today's rows, stores, sellers) were served from the
// first call's cache. Seen 2026-12-05: a 17:23 run got 15:00's empty row list
// and re-took all stores. Never cache any fetch in this route.
export const fetchCache = "force-no-store";
export const maxDuration = 300;

/**
 * GET /api/cron/stock-daily
 * Official 15:00 (Kyiv) stock cut. Called by an external scheduler
 * (cron-job.org, Europe/Kyiv) at 15:00, 15:05 and 15:10 — Vercel Hobby crons
 * drift within the hour. Each run snapshots only the stores still missing or
 * failed today; the 15:10 run (or the first run where nothing failed) notifies
 * sellers once. Poster is read-only here.
 *
 * Auth: `Authorization: Bearer <STOCK_CRON_SECRET>` (dedicated to the external
 * scheduler) or `<CRON_SECRET>`. `?force=1` runs outside the window (manual
 * catch-up); `&final=1` makes it notify even if some stores failed.
 */
export async function GET(req: Request) {
  const auth = checkCronAuthAny(req, [process.env.STOCK_CRON_SECRET, process.env.CRON_SECRET]);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const params = new URL(req.url).searchParams;
  const force = params.get("force") === "1";
  const now = new Date();
  const kyiv = kyivParts(now);
  const inWindow = kyiv.hour === SNAPSHOT_HOUR_KYIV && kyiv.minute < RUN_WINDOW_MINUTES;
  if (!force && !inWindow) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: `kyiv_time=${String(kyiv.hour).padStart(2, "0")}:${String(kyiv.minute).padStart(2, "0")}`,
    });
  }
  const final = force ? params.get("final") === "1" : kyiv.minute >= FINAL_RUN_MINUTE;

  const token = getPosterToken();
  if (!token) return NextResponse.json({ error: "poster_not_configured" }, { status: 503 });
  const supabase = getServerSupabase();
  if (!supabase) return NextResponse.json({ error: "db_error" }, { status: 503 });

  try {
    const result = await runStockDaily(supabaseStockDailyRepo(supabase), token, now, { final });
    console.info("[stock-daily]", JSON.stringify(result));
    return NextResponse.json({ ok: true, final, result });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown";
    console.error("[stock-daily] failed", message);
    return NextResponse.json({ error: message.startsWith("db_error") ? message : "run_failed" }, { status: 500 });
  }
}
