import { NextResponse } from "next/server";
import { checkCronAuth } from "@/lib/cronAuth";
import { getServerSupabase } from "@/lib/supabase";
import {
  runBreadWriteoffMaintenance,
  supabaseMaintenanceDeps,
} from "@/lib/admin/breadWriteoffMaintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Daily upkeep of bread write-off acts: 90-day photo retention, stuck
 * `posting` → `uncertain`, Telegram resend. Never writes to Poster.
 * Protected by CRON_SECRET (middleware lets /api/cron/* through).
 */
export async function GET(req: Request) {
  const auth = checkCronAuth(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const db = getServerSupabase();
  if (!db) return NextResponse.json({ error: "backend_unavailable" }, { status: 503 });
  try {
    const report = await runBreadWriteoffMaintenance(supabaseMaintenanceDeps(db));
    console.log(JSON.stringify({ level: "info", event: "bread_writeoff.maintenance", ...report }));
    return NextResponse.json({ ok: true, ...report });
  } catch (err) {
    const code = err instanceof Error ? err.message : "maintenance_failed";
    console.error(JSON.stringify({ level: "error", event: "bread_writeoff.maintenance_failed", code }));
    return NextResponse.json({ ok: false, error: code }, { status: 500 });
  }
}
