import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { getPosterToken } from "@/lib/poster";
import { isUuid, loadWriteoffActor } from "@/lib/writeoffAccess";
import { findActBy } from "@/lib/writeoffRuntime";
import { cancelAct } from "@/lib/writeoffFlow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/writeoff/<act_id>/cancel — «Скасувати» a failed act (Poster
 * rejected it, nothing was written there). Only the author or an admin.
 * Uncertain / posted acts are refused with 409 not_cancellable.
 */
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!isUuid(params.id)) return NextResponse.json({ error: "bad_id" }, { status: 400 });

  const db = getServerSupabase();
  if (!db) return NextResponse.json({ error: "db_error" }, { status: 503 });

  const actor = await loadWriteoffActor(db, session.uid);
  if (!actor) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  let act;
  try {
    act = await findActBy(db, "id", params.id);
  } catch (err) {
    const code = err instanceof Error && err.message === "not_installed" ? "not_installed" : "db_error";
    return NextResponse.json({ error: code }, { status: code === "not_installed" ? 503 : 500 });
  }
  if (!act) return NextResponse.json({ error: "not_found" }, { status: 404 });

  // Token → the route is read before cancelling (refused if the moving exists).
  const result = await cancelAct(db, actor, act, getPosterToken() ?? undefined);
  return NextResponse.json(result.body, { status: result.status });
}
