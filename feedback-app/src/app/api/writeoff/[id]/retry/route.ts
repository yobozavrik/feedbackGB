import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { getPosterToken } from "@/lib/poster";
import { isUuid, loadWriteoffActor } from "@/lib/writeoffAccess";
import { findActBy, writeoffAllowedFor } from "@/lib/writeoffRuntime";
import { retryAct } from "@/lib/writeoffFlow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/writeoff/<act_id>/retry — «Повторити» for a failed / uncertain act
 * using its stored lines and photo. Only the author or an admin. An uncertain
 * act is first looked up in Poster, so a retry never creates a second moving.
 * Sellers get 503 writeoff_disabled unless BREAD_WRITEOFF_ENABLED=1; admins
 * (role from the DB) are always allowed.
 */
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!isUuid(params.id)) return NextResponse.json({ error: "bad_id" }, { status: 400 });

  const db = getServerSupabase();
  if (!db) return NextResponse.json({ error: "db_error" }, { status: 503 });
  const token = getPosterToken();
  if (!token) return NextResponse.json({ error: "poster_not_configured" }, { status: 503 });

  const actor = await loadWriteoffActor(db, session.uid);
  if (!actor) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!writeoffAllowedFor(actor.isAdmin)) {
    return NextResponse.json({ error: "writeoff_disabled" }, { status: 503 });
  }

  let act;
  try {
    act = await findActBy(db, "id", params.id);
  } catch (err) {
    const code = err instanceof Error && err.message === "not_installed" ? "not_installed" : "db_error";
    return NextResponse.json({ error: code }, { status: code === "not_installed" ? 503 : 500 });
  }
  if (!act) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const result = await retryAct(db, token, actor, act);
  return NextResponse.json(result.body, { status: result.status });
}
