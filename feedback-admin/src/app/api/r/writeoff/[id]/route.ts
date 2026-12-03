import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabase";
import { rateLimit } from "@/lib/rateLimit";
import { ipFromRequest } from "@/lib/audit";
import { isUuid } from "@/lib/validation";

/**
 * Photo link of a bread write-off act, printed in the Poster moving comment
 * and in the Telegram report message: `/api/r/writeoff/<act_id>`.
 *
 * Auth: open on purpose (an accountant opens it from Poster without logging in
 * to the app). The act UUID is the capability (122 random bits, not
 * enumerable); a per-IP rate limit blocks scraping. Mirrors /api/r/photo.
 *
 * Photo kept 90 days (bread-writeoff-maintenance cron) → afterwards a small
 * «Фото видалено» page instead of an error. Same file in both apps
 * (scripts/check-shared-drift.sh).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNED_URL_TTL_SEC = 10 * 60;
const BUCKET = "bread-writeoff-photos";

function page(status: number, title: string, text: string): Response {
  const html = `<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><meta name="robots" content="noindex"></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F9F9FF;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#141B2B"><div style="max-width:320px;padding:24px;text-align:center"><div style="width:48px;height:48px;margin:0 auto 12px;border-radius:50%;background:#F1F3FF;display:flex;align-items:center;justify-content:center;font-size:22px">📷</div><h1 style="margin:0 0 6px;font-size:17px">${title}</h1><p style="margin:0;font-size:14px;line-height:1.5;color:#434654">${text}</p></div></body></html>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

export async function GET(req: Request, { params }: { params: { id: string } }): Promise<Response> {
  const id = params.id;
  if (!isUuid(id)) return NextResponse.json({ error: "bad_id" }, { status: 400 });

  const ip = ipFromRequest(req) ?? "unknown";
  let rl;
  try {
    rl = await rateLimit(`writeoff-photo:${ip}`, 60, 60_000);
  } catch (err) {
    console.error("Rate limiting failed on writeoff photo route:", err);
    return NextResponse.json({ error: "service_unavailable" }, { status: 503 });
  }
  if (!rl.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

  const supabase = getServerSupabase();
  if (!supabase) return NextResponse.json({ error: "supabase_not_configured" }, { status: 503 });

  const { data, error } = await supabase
    .from("bread_writeoffs")
    .select("id, act_code, photo_path, photo_deleted_at")
    .eq("id", id)
    .maybeSingle();
  if (error) {
    console.error("writeoff-photo db error", { code: error.code });
    return NextResponse.json({ error: "db_error" }, { status: 500 });
  }
  const row = data as { act_code: string; photo_path: string | null; photo_deleted_at: string | null } | null;
  if (!row) return page(404, "Акт не знайдено", "Перевірте посилання.");
  if (row.photo_deleted_at || !row.photo_path) {
    return page(
      410,
      "Фото видалено",
      `Фото списань зберігаються 90 днів. Сам акт ${row.act_code} є в Poster і в адмінці.`,
    );
  }

  const { data: signed, error: signErr } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(row.photo_path, SIGNED_URL_TTL_SEC);
  if (signErr || !signed?.signedUrl) {
    return page(404, "Фото недоступне", `Фото до акта ${row.act_code} не знайдено у сховищі.`);
  }
  return NextResponse.redirect(signed.signedUrl, 302);
}
