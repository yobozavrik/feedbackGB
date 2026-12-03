/**
 * Nightly upkeep of bread write-off acts (plan §13.7):
 *   1. photos older than 90 days → removed from the bucket, `photo_deleted_at`
 *   2. acts stuck in `posting` > 1 hour (request died mid-flight) → `uncertain`,
 *      so the next «Повторити» looks the moving up in Poster before creating
 *   3. posted (not dry-run) acts whose Telegram message failed → resend,
 *      at most 5 attempts, only for acts of the last 2 days
 * Never writes to Poster.
 */
import { getPhotoRedirectBaseUrl } from "@/lib/dailyReport";
import {
  buildWriteoffCaption,
  sendTelegramPhotoBytes,
  writeoffTelegramChatId,
  type WriteoffCaptionLine,
} from "@/lib/breadWriteoffTelegram";

export const PHOTO_RETENTION_DAYS = 90;
export const STUCK_POSTING_MINUTES = 60;
export const TELEGRAM_RESEND_DAYS = 2;
export const TELEGRAM_MAX_ATTEMPTS = 5;
const BATCH = 200;
const TABLE = "bread_writeoffs";
const BUCKET = "bread-writeoff-photos";

export interface PendingTelegramAct {
  id: string;
  act_code: string;
  store_id: number;
  poster_moving_id: number | null;
  lines: WriteoffCaptionLine[];
  total_qty: number;
  photo_path: string;
  photo_mime: string;
  tg_attempts: number;
  created_at: string;
}

export interface MaintenanceDeps {
  listExpiredPhotos(cutoffIso: string): Promise<Array<{ id: string; photo_path: string }>>;
  removePhotos(paths: string[]): Promise<boolean>;
  markPhotosDeleted(ids: string[], atIso: string): Promise<void>;
  markStuckUncertain(cutoffIso: string): Promise<number>;
  listTelegramPending(sinceIso: string): Promise<PendingTelegramAct[]>;
  downloadPhoto(path: string): Promise<Uint8Array | null>;
  storeNames(ids: number[]): Promise<Map<number, string>>;
  sendTelegram: ((bytes: Uint8Array, mime: string, caption: string) => Promise<number | null>) | null;
  markTelegram(id: string, patch: { tg_message_id?: number | null; tg_notified_at?: string; tg_attempts: number }): Promise<void>;
  linkFor(id: string): string | null;
  now(): Date;
}

export interface MaintenanceReport {
  photos_deleted: number;
  photos_failed: number;
  stuck_to_uncertain: number;
  telegram_sent: number;
  telegram_failed: number;
  telegram_skipped: boolean;
}

export async function runBreadWriteoffMaintenance(deps: MaintenanceDeps): Promise<MaintenanceReport> {
  const now = deps.now();
  const report: MaintenanceReport = {
    photos_deleted: 0,
    photos_failed: 0,
    stuck_to_uncertain: 0,
    telegram_sent: 0,
    telegram_failed: 0,
    telegram_skipped: deps.sendTelegram == null,
  };

  // 1. Photo retention.
  const cutoff = new Date(now.getTime() - PHOTO_RETENTION_DAYS * 86_400_000).toISOString();
  const expired = await deps.listExpiredPhotos(cutoff);
  if (expired.length) {
    if (await deps.removePhotos(expired.map((e) => e.photo_path))) {
      await deps.markPhotosDeleted(expired.map((e) => e.id), now.toISOString());
      report.photos_deleted = expired.length;
    } else {
      report.photos_failed = expired.length;
    }
  }

  // 2. Stuck acts.
  const stuckCutoff = new Date(now.getTime() - STUCK_POSTING_MINUTES * 60_000).toISOString();
  report.stuck_to_uncertain = await deps.markStuckUncertain(stuckCutoff);

  // 3. Telegram resend.
  if (deps.sendTelegram) {
    const since = new Date(now.getTime() - TELEGRAM_RESEND_DAYS * 86_400_000).toISOString();
    const pending = await deps.listTelegramPending(since);
    const names = await deps.storeNames([...new Set(pending.map((p) => p.store_id))]);
    for (const act of pending) {
      const attempts = act.tg_attempts + 1;
      try {
        const bytes = await deps.downloadPhoto(act.photo_path);
        if (!bytes) throw new Error("photo_missing");
        const caption = buildWriteoffCaption({
          storeName: names.get(act.store_id) ?? `Магазин ${act.store_id}`,
          createdAt: new Date(act.created_at),
          lines: act.lines,
          totalQty: act.total_qty,
          movingId: act.poster_moving_id,
          actCode: act.act_code,
          link: deps.linkFor(act.id),
          dryRun: false,
        });
        const messageId = await deps.sendTelegram(bytes, act.photo_mime, caption);
        await deps.markTelegram(act.id, { tg_message_id: messageId, tg_notified_at: now.toISOString(), tg_attempts: attempts });
        report.telegram_sent += 1;
      } catch {
        await deps.markTelegram(act.id, { tg_attempts: attempts }).catch(() => undefined);
        report.telegram_failed += 1;
      }
    }
  }
  return report;
}

type Db = any;

/** Supabase-backed dependencies for the cron route. */
export function supabaseMaintenanceDeps(db: Db): MaintenanceDeps {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = writeoffTelegramChatId(false);
  const base = getPhotoRedirectBaseUrl();
  return {
    async listExpiredPhotos(cutoffIso) {
      const { data, error } = await db
        .from(TABLE)
        .select("id, photo_path")
        .is("photo_deleted_at", null)
        .lt("created_at", cutoffIso)
        .order("created_at")
        .limit(BATCH);
      if (error) throw new Error("query_failed");
      return data ?? [];
    },
    async removePhotos(paths) {
      const { error } = await db.storage.from(BUCKET).remove(paths);
      return !error;
    },
    async markPhotosDeleted(ids, atIso) {
      const { error } = await db.from(TABLE).update({ photo_deleted_at: atIso, updated_at: atIso }).in("id", ids);
      if (error) throw new Error("update_failed");
    },
    async markStuckUncertain(cutoffIso) {
      const { data, error } = await db
        .from(TABLE)
        .update({ status: "uncertain", last_error: "stuck_posting", updated_at: new Date().toISOString() })
        .eq("status", "posting")
        .lt("updated_at", cutoffIso)
        .select("id");
      if (error) throw new Error("update_failed");
      return Array.isArray(data) ? data.length : 0;
    },
    async listTelegramPending(sinceIso) {
      const { data, error } = await db
        .from(TABLE)
        .select("id, act_code, store_id, poster_moving_id, lines, total_qty, photo_path, photo_mime, tg_attempts, created_at")
        .eq("status", "posted")
        .eq("dry_run", false)
        .is("tg_notified_at", null)
        .is("photo_deleted_at", null)
        .lt("tg_attempts", TELEGRAM_MAX_ATTEMPTS)
        .gte("created_at", sinceIso)
        .order("created_at")
        .limit(50);
      if (error) throw new Error("query_failed");
      return (data ?? []).map((r: PendingTelegramAct) => ({
        ...r,
        store_id: Number(r.store_id),
        poster_moving_id: r.poster_moving_id == null ? null : Number(r.poster_moving_id),
        total_qty: Number(r.total_qty),
        tg_attempts: Number(r.tg_attempts ?? 0),
        lines: Array.isArray(r.lines) ? r.lines : [],
      }));
    },
    async downloadPhoto(path) {
      const { data, error } = await db.storage.from(BUCKET).download(path);
      if (error || !data) return null;
      return new Uint8Array(await (data as Blob).arrayBuffer());
    },
    async storeNames(ids) {
      const out = new Map<number, string>();
      if (!ids.length) return out;
      const { data } = await db.from("v_stores").select("id, name").in("id", ids);
      for (const s of (data ?? []) as Array<{ id: number; name: string }>) out.set(Number(s.id), s.name);
      return out;
    },
    sendTelegram:
      botToken && chatId
        ? (bytes, mime, caption) => sendTelegramPhotoBytes(botToken, chatId, bytes, mime, caption)
        : null,
    async markTelegram(id, patch) {
      const { error } = await db.from(TABLE).update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw new Error("update_failed");
    },
    linkFor: (id) => (base ? `${base}/api/r/writeoff/${id}` : null),
    now: () => new Date(),
  };
}
