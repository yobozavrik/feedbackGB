import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getPosterToken } from "@/lib/poster";
import { getWriteoffCatalog } from "@/lib/writeoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/writeoff/catalog
 * Products eligible for bread write-off (categories 36/38) grouped by category.
 * The catalog is global; store selection happens only at submit time.
 */
export async function GET() {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const token = getPosterToken();
  if (!token) return NextResponse.json({ error: "poster_not_configured" }, { status: 503 });

  try {
    const categories = await getWriteoffCatalog(token);
    return NextResponse.json({ categories });
  } catch {
    return NextResponse.json({ error: "poster_unavailable" }, { status: 502 });
  }
}
