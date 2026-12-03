import { escapeHtml } from "./telegram";

/**
 * Telegram message for one bread write-off act: the act photo plus an HTML
 * caption (store, time, lines grouped by category, ⚠ over-stock lines, total,
 * Poster moving number, act code and the photo link).
 *
 * Used by the Mini App right after an act is posted and by the admin
 * maintenance cron when that first attempt failed.
 */

export interface WriteoffCaptionLine {
  name: string;
  num: number;
  category?: string | null;
  left_before?: number | null;
  over_stock?: boolean;
}

export interface WriteoffCaptionInput {
  storeName: string;
  createdAt: Date;
  lines: WriteoffCaptionLine[];
  totalQty: number;
  movingId: number | null;
  actCode: string;
  link: string | null;
  dryRun: boolean;
}

/** Telegram limits a photo caption to 1024 characters (after entity parsing). */
export const TELEGRAM_CAPTION_LIMIT = 1024;

function kyivShort(date: Date): string {
  return new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function visibleLength(html: string): number {
  return html.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt|quot);/g, "_").length;
}

export function buildWriteoffCaption(input: WriteoffCaptionInput): string {
  const head: string[] = [];
  if (input.dryRun) head.push("🧪 <b>СУХИЙ ПРОГІН</b> — у Poster нічого не записано");
  head.push("🗑 <b>Списання хлібу</b>");
  head.push(`🏪 ${escapeHtml(input.storeName)} · ${escapeHtml(kyivShort(input.createdAt))}`);

  const groups = new Map<string, WriteoffCaptionLine[]>();
  for (const line of input.lines) {
    const key = line.category?.trim() || "";
    const list = groups.get(key) ?? [];
    list.push(line);
    groups.set(key, list);
  }
  const body: string[] = [];
  for (const [category, lines] of groups) {
    if (category) body.push(`<b>${escapeHtml(category)}</b>`);
    for (const l of lines) {
      const warn =
        l.over_stock && l.left_before != null ? ` ⚠️ залишок ${l.left_before}` : l.over_stock ? " ⚠️" : "";
      body.push(`• ${escapeHtml(l.name)} — ${l.num} шт${warn}`);
    }
  }

  const tail: string[] = [`<b>Разом: ${input.totalQty} шт</b>`];
  if (input.movingId != null) tail.push(`Poster: переміщення #${input.movingId}`);
  tail.push(
    input.link
      ? `Акт ${escapeHtml(input.actCode)} · <a href="${escapeHtml(input.link)}">фото</a>`
      : `Акт ${escapeHtml(input.actCode)}`,
  );

  // Keep under the caption limit: drop item lines from the end, then say how
  // many were hidden. Header and totals always stay.
  let shown = body.slice();
  const compose = (items: string[], hidden: number) =>
    [...head, "", ...items, ...(hidden > 0 ? [`… ще ${hidden} рядк.`] : []), "", ...tail].join("\n");
  let caption = compose(shown, 0);
  let hidden = 0;
  while (visibleLength(caption) > TELEGRAM_CAPTION_LIMIT && shown.length > 0) {
    shown = shown.slice(0, -1);
    hidden += 1;
    caption = compose(shown, hidden);
  }
  return caption;
}

/** Chat for write-off messages. In a dry run only an explicit test chat is used. */
export function writeoffTelegramChatId(dryRun: boolean): string | null {
  const explicit = process.env.BREAD_WRITEOFF_TELEGRAM_CHAT_ID?.trim();
  if (explicit) return explicit;
  if (dryRun) return null;
  const fallback = (process.env.TELEGRAM_REPORT_CHAT_ID ?? process.env.TELEGRAM_CHAT_ID)?.trim();
  return fallback || null;
}

/**
 * Sends the photo bytes (multipart upload, so no public URL is needed) with an
 * HTML caption. Returns the Telegram message_id, or throws a short code. The
 * bot token never appears in the thrown error.
 */
export async function sendTelegramPhotoBytes(
  botToken: string,
  chatId: string,
  bytes: Uint8Array,
  mime: string,
  caption: string,
  timeoutMs = 10_000,
): Promise<number | null> {
  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const form = new FormData();
  form.set("chat_id", chatId);
  form.set("caption", caption);
  form.set("parse_mode", "HTML");
  form.set("photo", new Blob([new Uint8Array(bytes)], { type: mime }), `writeoff.${ext}`);

  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error("telegram_unavailable");
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error("bread-writeoff sendPhoto failed", { status: res.status, body: text.slice(0, 300) });
    throw new Error(`telegram_http_${res.status}`);
  }
  try {
    const json = (await res.json()) as { result?: { message_id?: number } };
    return json.result?.message_id ?? null;
  } catch {
    return null;
  }
}
