import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { getPosterToken } from "@/lib/poster";
import { loadWriteoffActor, parseSubmission, readBoundedForm } from "@/lib/writeoffAccess";
import { submitAct } from "@/lib/writeoffFlow";
import { writeoffAllowedFor } from "@/lib/writeoffRuntime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/writeoff — multipart/form-data:
 *   store_id, client_submission_id (uuid), items (JSON [{product_id, num}]),
 *   photo (JPEG/PNG/WebP ≤ 2 MB, mandatory).
 *
 * Stores the photo, then creates a Poster moving store storage → «Списання
 * ХЛІБА» (54) and posts the photo to the report group. Idempotent per
 * client_submission_id: resending a failed/uncertain act retries it safely.
 * BREAD_WRITEOFF_DRY_RUN=1 skips every Poster write (acts get dry_run=true).
 * Sellers get 503 writeoff_disabled unless BREAD_WRITEOFF_ENABLED=1; admins
 * (role from the DB) are always allowed.
 */
export async function POST(req: Request) {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const form = await readBoundedForm(req);
  if (form === "too_large") return NextResponse.json({ error: "photo_too_large" }, { status: 413 });
  if (!form) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const parsed = await parseSubmission(form);
  if ("error" in parsed) {
    const status = parsed.error === "photo_too_large" ? 413 : 400;
    return NextResponse.json({ error: parsed.error }, { status });
  }

  const db = getServerSupabase();
  if (!db) return NextResponse.json({ error: "db_error" }, { status: 503 });
  const token = getPosterToken();
  if (!token) return NextResponse.json({ error: "poster_not_configured" }, { status: 503 });

  const actor = await loadWriteoffActor(db, session.uid);
  if (!actor) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!writeoffAllowedFor(actor.isAdmin)) {
    return NextResponse.json({ error: "writeoff_disabled" }, { status: 503 });
  }

  const result = await submitAct(db, token, actor, parsed);
  return NextResponse.json(result.body, { status: result.status });
}
