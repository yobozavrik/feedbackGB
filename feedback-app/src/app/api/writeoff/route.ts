import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";
import { getPosterToken, posterPost } from "@/lib/poster";
import { resolveStorageId, getSellerStores } from "@/lib/stock";
import {
  BREAD_WRITEOFF_STORAGE_ID,
  getWriteoffCatalog,
  writeoffCatalogMap,
} from "@/lib/writeoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ITEMS = 200;

interface SubmitItem {
  product_id: number;
  num: number;
}

function kyivTimestamp(): string {
  // "YYYY-MM-DD HH:MM:SS" in Kyiv time (Poster expects account-local time).
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date());
}

/**
 * POST /api/writeoff
 * Body: { store_id, client_submission_id (uuid), items:[{product_id, num}], comment? }
 *
 * Creates a Poster moving from the seller's store storage to «Списання ХЛІБА».
 * Access: a seller only for a store they are attached to; admin for any store.
 * Idempotent per client_submission_id (never double-posts to Poster).
 */
export async function POST(req: Request) {
  const session = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  let body: {
    store_id?: unknown;
    client_submission_id?: unknown;
    items?: unknown;
    comment?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  const storeId = Number(body.store_id);
  const csid = typeof body.client_submission_id === "string" ? body.client_submission_id : "";
  const comment =
    typeof body.comment === "string" ? body.comment.trim().slice(0, 500) : "";
  if (!Number.isInteger(storeId) || storeId <= 0) {
    return NextResponse.json({ error: "invalid_store" }, { status: 400 });
  }
  if (!UUID_RE.test(csid)) {
    return NextResponse.json({ error: "invalid_submission_id" }, { status: 400 });
  }
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > MAX_ITEMS) {
    return NextResponse.json({ error: "invalid_items" }, { status: 400 });
  }
  const items: SubmitItem[] = [];
  for (const raw of body.items as unknown[]) {
    const r = raw as { product_id?: unknown; num?: unknown };
    const pid = Number(r.product_id);
    const num = Number(r.num);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(num) || num <= 0) {
      return NextResponse.json({ error: "invalid_line" }, { status: 400 });
    }
    items.push({ product_id: pid, num });
  }

  const supabase = getServerSupabase();
  if (!supabase) return NextResponse.json({ error: "db_error" }, { status: 503 });
  const token = getPosterToken();
  if (!token) return NextResponse.json({ error: "poster_not_configured" }, { status: 503 });

  // Access + source. Re-check role and is_active from the DB — the signed
  // session can be up to 14 days stale (demoted/deactivated users must lose
  // the admin path), matching the seller gate which reloads via getSellerStores.
  const { data: actor, error: actorError } = await supabase
    .from("users")
    .select("role, is_active")
    .eq("id", session.uid)
    .maybeSingle();
  if (actorError || !actor || !actor.is_active) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const isAdmin = actor.role === "admin" || actor.role === "super_admin";
  let source: "home_store" | "replacement_permission" | "admin";
  if (isAdmin) {
    source = "admin";
  } else {
    const stores = await getSellerStores(supabase, session.uid);
    if (stores == null) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const match = stores.find((s) => s.id === storeId);
    if (!match) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    source = match.kind === "home" ? "home_store" : "replacement_permission";
  }

  // Validate every line against the live write-off catalog (cats 36/38).
  let catalogMap;
  try {
    catalogMap = writeoffCatalogMap(await getWriteoffCatalog(token));
  } catch {
    return NextResponse.json({ error: "poster_unavailable" }, { status: 502 });
  }
  const lines: Array<{ product_id: number; ingredient_id: number; name: string; unit: string; num: number }> = [];
  for (const it of items) {
    const cat = catalogMap.get(it.product_id);
    if (!cat) return NextResponse.json({ error: "product_not_allowed" }, { status: 422 });
    lines.push({
      product_id: it.product_id,
      ingredient_id: cat.ingredient_id,
      name: cat.name,
      unit: cat.unit,
      num: it.num,
    });
  }

  // Resolve source storage (store's own storage).
  let fromStorage: number | null;
  try {
    fromStorage = await resolveStorageId(storeId, token);
  } catch {
    return NextResponse.json({ error: "poster_unavailable" }, { status: 502 });
  }
  if (fromStorage == null) {
    return NextResponse.json({ error: "storage_unmapped" }, { status: 409 });
  }

  // Idempotency: claim the submission id. Unique violation → already handled.
  const insert = await supabase
    .from("bread_writeoffs")
    .insert({
      store_id: storeId,
      from_storage_id: fromStorage,
      to_storage_id: BREAD_WRITEOFF_STORAGE_ID,
      created_by: session.uid,
      source,
      client_submission_id: csid,
      status: "posting",
      lines,
      comment: comment || null,
    })
    .select("id")
    .single();

  if (insert.error) {
    if (insert.error.code === "23505") {
      const { data: existing } = await supabase
        .from("bread_writeoffs")
        .select("status, poster_moving_id")
        .eq("client_submission_id", csid)
        .maybeSingle();
      if (existing?.status === "posted") {
        return NextResponse.json({ ok: true, moving_id: existing.poster_moving_id, duplicate: true });
      }
      return NextResponse.json({ error: "in_progress" }, { status: 409 });
    }
    return NextResponse.json({ error: "db_error" }, { status: 500 });
  }
  const rowId = (insert.data as { id: string }).id;

  // Create the Poster moving: store storage → «Списання ХЛІБА».
  const postBody: Record<string, string> = {
    "moving[date]": kyivTimestamp(),
    "moving[from_storage_id]": String(fromStorage),
    "moving[to_storage_id]": String(BREAD_WRITEOFF_STORAGE_ID),
    "moving[comment]": comment || "Списання хлібу (апка)",
  };
  // Verified against real Poster movings to storage 54 (storage.getMove): every
  // line uses type 2 (товар) with id = product_id, num in pieces — NOT the raw
  // ingredient_id/type 1. Bread/pies in cats 36/38 are menu type 2 products.
  lines.forEach((l, i) => {
    postBody[`ingredient[${i}][id]`] = String(l.product_id);
    postBody[`ingredient[${i}][type]`] = "2"; // товар (product)
    postBody[`ingredient[${i}][num]`] = String(l.num);
  });

  try {
    const movingId = await posterPost<number | string>("storage.createMoving", token, postBody);
    const moving = Number(movingId);
    await supabase
      .from("bread_writeoffs")
      .update({
        status: "posted",
        poster_moving_id: Number.isFinite(moving) ? moving : null,
        posted_at: new Date().toISOString(),
      })
      .eq("id", rowId);
    return NextResponse.json({ ok: true, moving_id: Number.isFinite(moving) ? moving : null });
  } catch (err) {
    const code = err instanceof Error ? err.message : "poster_error";
    await supabase
      .from("bread_writeoffs")
      .update({ status: "failed", last_error: code })
      .eq("id", rowId);
    return NextResponse.json({ error: "poster_unavailable" }, { status: 502 });
  }
}
