/**
 * Real implementations of the write-off engine's dependencies (Supabase table
 * + private bucket, Poster, Telegram). Server-only; the routes use this, the
 * unit tests use fakes instead (see writeoffService.ts).
 */
import { PosterApiError, posterPost, posterRequest } from "./poster";
import { getPhotoRedirectBaseUrl } from "./dailyReport";
import {
  buildWriteoffCaption,
  sendTelegramPhotoBytes,
  writeoffTelegramChatId,
} from "./breadWriteoffTelegram";
import type { PosterMoveDetail } from "./writeoffChecks";
import type {
  ActPatch,
  ActRow,
  ActStatus,
  PosterMoveSummary,
  WriteoffDeps,
} from "./writeoffService";

export const WRITEOFF_TABLE = "bread_writeoffs";
export const WRITEOFF_BUCKET = "bread-writeoff-photos";

type Db = any;

/**
 * Kill switch for creating acts (and therefore Poster movings store storage →
 * «Списання ХЛІБА»). OFF unless `BREAD_WRITEOFF_ENABLED=1` is set explicitly:
 * the owner has frozen write-offs for sellers until further notice. Admins
 * (role re-read from the DB) may still create acts — that is how the flow is
 * tested in production. When off, a seller's POST /api/writeoff and /retry
 * answer 503 `writeoff_disabled` before the flow, DB writes or Poster, and
 * the menu hides the tile. Reading «Мої акти» / the admin list is unaffected.
 */
export function writeoffEnabled(): boolean {
  const v = process.env.BREAD_WRITEOFF_ENABLED?.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

/** Who may create acts right now: everyone when enabled, otherwise admins only. */
export function writeoffAllowedFor(isAdmin: boolean): boolean {
  return writeoffEnabled() || isAdmin;
}

/** `BREAD_WRITEOFF_DRY_RUN=1` — never write to Poster (acts are marked dry_run). */
export function writeoffDryRun(): boolean {
  const v = process.env.BREAD_WRITEOFF_DRY_RUN?.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

export function writeoffPhotoLink(actId: string): string | null {
  const base = getPhotoRedirectBaseUrl();
  return base ? `${base}/api/r/writeoff/${actId}` : null;
}

/** Supabase/PostgREST codes for "table does not exist" (migration 061 not applied). */
export function isMissingTable(error: { code?: string } | null | undefined): boolean {
  return !!error && (error.code === "42P01" || error.code === "PGRST205");
}

function dbError(error: { code?: string }, fallback: string): Error {
  return new Error(isMissingTable(error) ? "not_installed" : fallback);
}

export const ACT_COLUMNS =
  "id, act_code, store_id, from_storage_id, to_storage_id, created_by, source, client_submission_id, status, dry_run, moving_date, poster_moving_id, lines, total_qty, over_stock_count, photo_path, photo_mime, photo_deleted_at, tg_message_id, tg_notified_at, tg_attempts, attempts, last_error, created_at, posted_at, updated_at";

export function normalizeAct(raw: Record<string, unknown>): ActRow {
  return {
    ...(raw as unknown as ActRow),
    store_id: Number(raw.store_id),
    from_storage_id: Number(raw.from_storage_id),
    to_storage_id: Number(raw.to_storage_id),
    poster_moving_id: raw.poster_moving_id == null ? null : Number(raw.poster_moving_id),
    tg_message_id: raw.tg_message_id == null ? null : Number(raw.tg_message_id),
    total_qty: Number(raw.total_qty),
    over_stock_count: Number(raw.over_stock_count ?? 0),
    tg_attempts: Number(raw.tg_attempts ?? 0),
    attempts: Number(raw.attempts ?? 0),
    lines: Array.isArray(raw.lines) ? (raw.lines as ActRow["lines"]) : [],
  };
}

export async function findActBy(db: Db, column: "id" | "client_submission_id", value: string): Promise<ActRow | null> {
  const { data, error } = await db.from(WRITEOFF_TABLE).select(ACT_COLUMNS).eq(column, value).maybeSingle();
  if (error) throw dbError(error, "db_read_failed");
  return data ? normalizeAct(data) : null;
}

/** Inserts a new act. Returns "duplicate" when the client_submission_id is taken. */
export async function insertAct(db: Db, row: Omit<ActRow, "created_at" | "posted_at" | "photo_deleted_at" | "tg_message_id" | "tg_notified_at" | "poster_moving_id" | "last_error">): Promise<"ok" | "duplicate"> {
  const { error } = await db.from(WRITEOFF_TABLE).insert({ ...row, attempts: 1 });
  if (!error) return "ok";
  if (error.code === "23505") return "duplicate";
  throw dbError(error, "db_insert_failed");
}

/**
 * Atomic claim for a retry: `previous → posting` only if the row is still in
 * `previous`. Returns false when another request got there first.
 */
export async function claimAct(db: Db, act: ActRow, previous: ActStatus): Promise<boolean> {
  let query = db
    .from(WRITEOFF_TABLE)
    .update({ status: "posting", attempts: act.attempts + 1, updated_at: new Date().toISOString() })
    .eq("id", act.id)
    .eq("status", previous);
  // posting → posting (a stale request) changes no status: the row's
  // updated_at is the compare-and-set token, so two retries never both win.
  if (act.updated_at) query = query.eq("updated_at", act.updated_at);
  else if (previous === "posting") return false;
  const { data, error } = await query.select("id");
  if (error) throw dbError(error, "db_update_failed");
  return Array.isArray(data) && data.length === 1;
}

/**
 * Cancels a `failed` act (compare-and-set: only from `failed`, so it can never
 * race a retry that already claimed the act). false = status changed meanwhile.
 */
export async function cancelActRow(
  db: Db,
  id: string,
  by: string,
  from: "failed" | "uncertain" = "failed",
): Promise<boolean> {
  const now = new Date().toISOString();
  const { data, error } = await db
    .from(WRITEOFF_TABLE)
    .update({ status: "cancelled", cancelled_at: now, cancelled_by: by, updated_at: now })
    .eq("id", id)
    .eq("status", from)
    .select("id");
  if (error) throw dbError(error, "db_update_failed");
  return Array.isArray(data) && data.length === 1;
}

/** act_code of another act that already holds this Poster moving, else null. */
export async function movingTakenBy(db: Db, movingId: number, exceptActId: string): Promise<string | null> {
  const { data, error } = await db
    .from(WRITEOFF_TABLE)
    .select("act_code")
    .eq("poster_moving_id", movingId)
    .neq("id", exceptActId)
    .limit(1);
  if (error) throw dbError(error, "db_read_failed");
  return Array.isArray(data) && data.length > 0 ? String(data[0].act_code) : null;
}

/**
 * Acts of a store that still need a decision (in flight, outcome unknown, or
 * failed and not cancelled): a new act for that store waits until they are
 * resolved, like a night with an unresolved document waits for the operator.
 */
export async function openActsOfStore(db: Db, storeId: number): Promise<Array<{ act_code: string; status: ActStatus }>> {
  const { data, error } = await db
    .from(WRITEOFF_TABLE)
    .select("act_code, status")
    .eq("store_id", storeId)
    .in("status", ["posting", "uncertain", "failed"])
    .order("created_at", { ascending: true })
    .limit(10);
  if (error) throw dbError(error, "db_read_failed");
  return (data ?? []).map((r: { act_code: string; status: ActStatus }) => ({ act_code: r.act_code, status: r.status }));
}

export async function updateAct(db: Db, id: string, patch: ActPatch): Promise<void> {
  const { error } = await db
    .from(WRITEOFF_TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw dbError(error, "db_update_failed");
}

export async function uploadActPhoto(db: Db, path: string, bytes: Uint8Array, mime: string): Promise<boolean> {
  const { error } = await db.storage.from(WRITEOFF_BUCKET).upload(path, bytes, { contentType: mime, upsert: true });
  return !error;
}

export async function downloadActPhoto(db: Db, path: string): Promise<Uint8Array | null> {
  const { data, error } = await db.storage.from(WRITEOFF_BUCKET).download(path);
  if (error || !data) return null;
  return new Uint8Array(await (data as Blob).arrayBuffer());
}

/** Signed URLs (10 min) for thumbnails; acts whose photo was deleted get null. */
export async function signedPhotoUrls(db: Db, acts: ActRow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const live = acts.filter((a) => !a.photo_deleted_at && a.photo_path);
  if (live.length === 0) return out;
  const { data, error } = await db.storage
    .from(WRITEOFF_BUCKET)
    .createSignedUrls(live.map((a) => a.photo_path), 600);
  if (error || !Array.isArray(data)) return out;
  data.forEach((item: { path?: string | null; signedUrl?: string | null }, i: number) => {
    if (item?.signedUrl) out.set(live[i].id, item.signedUrl);
  });
  return out;
}

type RawMove = {
  moving_id: number | string;
  date: string;
  from_storage: number | string;
  to_storage: number | string;
  delete?: number | string;
  comment?: string;
};
type RawMoveDetail = {
  moving_id?: number | string;
  date?: string;
  delete?: number | string;
  deleted?: number | string;
  from_storage?: number | string;
  to_storage?: number | string;
  ingredients?: Array<{ product_id?: number | string; ingredient_num?: number | string; type?: number | string }>;
};

export function buildWriteoffDeps(db: Db, token: string, storeName: string): WriteoffDeps {
  const dryRun = writeoffDryRun();
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = writeoffTelegramChatId(dryRun);
  return {
    repo: {
      update: (id, patch) => updateAct(db, id, patch),
      read: (id) => findActBy(db, "id", id),
      movingTakenBy: (movingId, exceptActId) => movingTakenBy(db, movingId, exceptActId),
    },
    photos: { download: (path) => downloadActPhoto(db, path) },
    poster: {
      async createMoving(body) {
        if (dryRun) throw new Error("dry_run_write_blocked"); // belt and braces
        const id = await posterPost<number | string>("storage.createMoving", token, body);
        const n = Number(id);
        return Number.isFinite(n) && n > 0 ? n : null;
      },
      async listMoves(day): Promise<PosterMoveSummary[]> {
        const ymd = day.replace(/-/g, "");
        // camelCase per Poster (date_from/date_to are silently ignored → a month of moves).
        const rows = await posterRequest<RawMove[]>("storage.getMoves", { dateFrom: ymd, dateTo: ymd }, token);
        if (!Array.isArray(rows)) throw new Error("poster_invalid_moves");
        return rows.map((m) => ({
          moving_id: Number(m.moving_id),
          date: String(m.date ?? ""),
          from_storage: Number(m.from_storage),
          to_storage: Number(m.to_storage),
          deleted: String(m.delete ?? "0") === "1",
          comment: typeof m.comment === "string" ? m.comment : "",
        }));
      },
      async getMove(movingId): Promise<PosterMoveDetail | null> {
        let res: RawMoveDetail[] | RawMoveDetail;
        try {
          res = await posterRequest<RawMoveDetail[] | RawMoveDetail>(
            "storage.getMove",
            { move_id: String(movingId), timezone: "client" },
            token,
          );
        } catch (err) {
          // {"error":32,"message":"move_id is undefined"}: no such moving (deleted).
          if (err instanceof PosterApiError && err.detail?.startsWith("32:")) return null;
          throw err;
        }
        const detail = Array.isArray(res) ? res[0] : res;
        if (!detail || !Array.isArray(detail.ingredients)) throw new Error("poster_invalid_move");
        return {
          moving_id: Number(detail.moving_id),
          date: String(detail.date ?? ""),
          deleted: String(detail.delete ?? detail.deleted ?? "0") === "1",
          from_storage: Number(detail.from_storage),
          to_storage: Number(detail.to_storage),
          lines: detail.ingredients.map((l) => ({
            product_id: Number(l.product_id),
            num: Number(l.ingredient_num),
            type: Number(l.type),
          })),
        };
      },
    },
    telegram:
      botToken && chatId
        ? { send: (bytes, mime, caption) => sendTelegramPhotoBytes(botToken, chatId, bytes, mime, caption) }
        : null,
    buildCaption: (act, link, movingId) =>
      buildWriteoffCaption({
        storeName,
        createdAt: new Date(act.created_at),
        lines: act.lines,
        totalQty: act.total_qty,
        movingId,
        actCode: act.act_code,
        link,
        dryRun,
      }),
    dryRun,
    linkFor: writeoffPhotoLink,
    async authorName(userId) {
      const { data, error } = await db.from("users").select("full_name").eq("id", userId).maybeSingle();
      if (error) return null;
      const name = typeof data?.full_name === "string" ? data.full_name.trim() : "";
      return name || null;
    },
    storeName,
    now: () => new Date(),
  };
}
