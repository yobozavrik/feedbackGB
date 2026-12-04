/**
 * Bread write-off act engine (plan §13). Framework-free on purpose: every
 * outside effect (DB, photo storage, Poster, Telegram, clock) comes in through
 * `WriteoffDeps`, so the full state machine is unit-tested without touching
 * Poster or the database.
 *
 * Act life cycle:
 *   insert `posting` → photo stored → Poster moving → `posted`
 *                                        ├─ Poster said "error"     → `failed`    (retry = create again)
 *                                        └─ timeout / 5xx / garbage → `uncertain` (retry = look up first)
 * A retry atomically claims `failed|uncertain → posting`, so two taps on
 * «Повторити» can never create two movings.
 */
import { isDefinitePosterRejection } from "./poster";
import { checkMovingReadback, type PosterMoveDetail } from "./writeoffChecks";

export type { PosterMoveDetail };

/** `cancelled` — a `failed` act dropped by its author/admin; never retried. */
export type ActStatus = "posting" | "posted" | "failed" | "uncertain" | "cancelled";
export type ActSource = "home_store" | "replacement_permission" | "admin";

export interface ActLine {
  product_id: number;
  ingredient_id: number;
  name: string;
  unit: string;
  category: string;
  num: number;
  /** Poster leftover on the store storage when the act was made (null = unknown). */
  left_before: number | null;
  over_stock: boolean;
}

export interface ActRow {
  id: string;
  act_code: string;
  store_id: number;
  from_storage_id: number;
  to_storage_id: number;
  created_by: string;
  source: ActSource;
  client_submission_id: string;
  status: ActStatus;
  dry_run: boolean;
  moving_date: string;
  poster_moving_id: number | null;
  lines: ActLine[];
  total_qty: number;
  over_stock_count: number;
  photo_path: string;
  photo_mime: string;
  photo_deleted_at: string | null;
  tg_message_id: number | null;
  tg_notified_at: string | null;
  tg_attempts: number;
  attempts: number;
  last_error: string | null;
  created_at: string;
  posted_at: string | null;
}

export type ActPatch = Partial<
  Pick<
    ActRow,
    | "status"
    | "poster_moving_id"
    | "last_error"
    | "posted_at"
    | "tg_message_id"
    | "tg_notified_at"
    | "tg_attempts"
    | "dry_run"
  >
>;

export interface PosterMoveSummary {
  moving_id: number;
  date: string;
  from_storage: number;
  to_storage: number;
}
export interface PosterMoveLine {
  product_id: number;
  num: number;
}

export interface WriteoffDeps {
  repo: {
    update(id: string, patch: ActPatch): Promise<void>;
  };
  photos: {
    download(path: string): Promise<Uint8Array | null>;
  };
  poster: {
    /** storage.createMoving → moving id. Throws PosterApiError. */
    createMoving(body: Record<string, string>): Promise<number | null>;
    /** storage.getMoves for one Kyiv day (Poster ignores the filter; caller filters). */
    listMoves(day: string): Promise<PosterMoveSummary[]>;
    /** storage.getMove → its lines (product id + quantity). */
    getMoveLines(movingId: number): Promise<PosterMoveLine[] | null>;
    /** storage.getMove → storages + typed lines, for the post-create read-back. */
    getMove(movingId: number): Promise<PosterMoveDetail | null>;
  };
  /** null = Telegram not configured for this run. */
  telegram: {
    send(bytes: Uint8Array, mime: string, caption: string): Promise<number | null>;
  } | null;
  buildCaption(act: ActRow, link: string | null, movingId: number | null): string;
  dryRun: boolean;
  /** Public photo link (/api/r/writeoff/<id>) or null when no base URL is known. */
  linkFor(actId: string): string | null;
  storeName: string;
  now(): Date;
}

export interface ProcessResult {
  status: ActStatus;
  moving_id: number | null;
  dry_run: boolean;
  telegram: "sent" | "skipped" | "failed";
  /** Short machine code for the client when status is not `posted`. */
  error?: "poster_rejected" | "poster_uncertain" | "check_failed";
  /**
   * Read-back of the created moving (chain check 5): true = Poster holds
   * exactly this act, false = it differs, null = not checked (dry run) or
   * Poster could not be read back.
   */
  verified?: boolean | null;
}

// ---------------------------------------------------------------- helpers --

/** First 8 hex chars of the act id, upper-case — printed on the act and in Poster. */
export function actCodeFor(id: string): string {
  return id.replace(/-/g, "").slice(0, 8).toUpperCase();
}

/** Poster-local wall time "YYYY-MM-DD HH:MM:00" (Europe/Kyiv). Seconds are zeroed
 *  because Poster stores moving dates with minute precision. */
export function kyivMovingDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  // sv-SE → "2026-12-03 18:42"
  return `${parts.replace("T", " ")}:00`;
}

/** UTC instant of 00:00 Europe/Kyiv on the Kyiv day that contains `now`. */
export function kyivDayStart(now: Date): Date {
  const day = kyivMovingDate(now).slice(0, 10);
  for (const offset of ["+02:00", "+03:00"]) {
    const candidate = new Date(`${day}T00:00:00${offset}`);
    if (kyivMovingDate(candidate) === `${day} 00:00:00`) return candidate;
  }
  return new Date(`${day}T00:00:00+02:00`);
}

export function photoPathFor(storeId: number, movingDate: string, actId: string, mime: string): string {
  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  return `${storeId}/${movingDate.slice(0, 10)}/${actId}.${ext}`;
}

/** Sniffs JPEG / PNG / WebP by magic bytes (the declared type is not trusted). */
export function sniffImage(bytes: Uint8Array): { mime: string; ext: string } | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) {
    return { mime: "image/png", ext: "png" };
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

export interface CatalogEntry {
  product_id: number;
  ingredient_id: number;
  name: string;
  unit: string;
  category_name: string;
}

/**
 * Builds act lines from submitted quantities. Duplicate product ids are merged.
 * `leftovers` maps ingredient_id → quantity; null means Poster did not answer
 * (left_before stays null and nothing is flagged — the act is never blocked).
 */
export function computeLines(
  items: Array<{ product_id: number; num: number }>,
  catalog: Map<number, CatalogEntry>,
  leftovers: Map<number, number> | null,
): { lines: ActLine[] } | { error: "product_not_allowed" } {
  const merged = new Map<number, number>();
  for (const it of items) merged.set(it.product_id, (merged.get(it.product_id) ?? 0) + it.num);
  const lines: ActLine[] = [];
  for (const [productId, num] of merged) {
    const entry = catalog.get(productId);
    if (!entry) return { error: "product_not_allowed" };
    const left = leftovers ? (leftovers.get(entry.ingredient_id) ?? 0) : null;
    lines.push({
      product_id: productId,
      ingredient_id: entry.ingredient_id,
      name: entry.name,
      unit: entry.unit,
      category: entry.category_name,
      num,
      left_before: left,
      over_stock: left != null && num > left,
    });
  }
  return { lines };
}

/** Comment on the Poster moving. Poster's limit is unknown — stay short. */
export function buildMovingComment(storeName: string, actCode: string, link: string | null): string {
  const base = `Списання хлібу · ${storeName.slice(0, 60)} · акт ${actCode}`;
  return link ? `${base} · фото: ${link}` : base;
}

export function movingBody(act: ActRow, comment: string): Record<string, string> {
  const body: Record<string, string> = {
    "moving[date]": act.moving_date,
    "moving[from_storage_id]": String(act.from_storage_id),
    "moving[to_storage_id]": String(act.to_storage_id),
    "moving[comment]": comment,
  };
  // Verified against real movings to storage 54 (storage.getMove): every line
  // is type 2 (товар) with id = product_id and num in pieces.
  act.lines.forEach((l, i) => {
    body[`ingredient[${i}][id]`] = String(l.product_id);
    body[`ingredient[${i}][type]`] = "2";
    body[`ingredient[${i}][num]`] = String(l.num);
  });
  return body;
}

/**
 * Looks for a moving this act may already have created (the previous attempt
 * timed out). Poster returns no comment in getMoves/getMove, so the match is:
 * same minute + same storages + identical product quantities.
 * Returns the moving id, null when there is none, throws when Poster cannot
 * be read (the act then stays `uncertain`).
 */
export async function findExistingMoving(act: ActRow, poster: WriteoffDeps["poster"]): Promise<number | null> {
  const minute = act.moving_date.slice(0, 16);
  const moves = await poster.listMoves(act.moving_date.slice(0, 10));
  const candidates = moves.filter(
    (m) =>
      String(m.date).slice(0, 16) === minute &&
      Number(m.from_storage) === act.from_storage_id &&
      Number(m.to_storage) === act.to_storage_id,
  );
  const want = new Map(act.lines.map((l) => [l.product_id, l.num]));
  for (const c of candidates.slice(0, 10)) {
    const lines = await poster.getMoveLines(c.moving_id);
    if (!lines) continue;
    const got = new Map<number, number>();
    for (const l of lines) got.set(l.product_id, (got.get(l.product_id) ?? 0) + l.num);
    if (got.size !== want.size) continue;
    let same = true;
    for (const [pid, num] of want) if (Math.abs((got.get(pid) ?? -1) - num) > 1e-9) same = false;
    if (same) return c.moving_id;
  }
  return null;
}

// ------------------------------------------------------------- engine ------

/**
 * Runs one claimed act (status already `posting`) to a final state.
 * `previous` is the status before this attempt: `uncertain` forces a Poster
 * lookup before any create. `photoBytes` avoids a re-download on first post.
 */
export async function processAct(
  act: ActRow,
  previous: ActStatus | "new",
  deps: WriteoffDeps,
  photoBytes?: Uint8Array,
): Promise<ProcessResult> {
  let movingId: number | null = null;
  let verified: boolean | null = null;

  if (deps.dryRun) {
    await deps.repo.update(act.id, {
      status: "posted",
      dry_run: true,
      poster_moving_id: null,
      posted_at: deps.now().toISOString(),
      last_error: null,
    });
  } else {
    let alreadyCreated: number | null = null;
    if (previous === "uncertain") {
      try {
        alreadyCreated = await findExistingMoving(act, deps.poster);
      } catch {
        await deps.repo.update(act.id, { status: "uncertain", last_error: "check_failed" });
        return { status: "uncertain", moving_id: null, dry_run: false, telegram: "skipped", error: "check_failed" };
      }
    }

    if (alreadyCreated != null) {
      movingId = alreadyCreated;
    } else {
      const comment = buildMovingComment(deps.storeName, act.act_code, deps.linkFor(act.id));
      try {
        movingId = await deps.poster.createMoving(movingBody(act, comment));
      } catch (err) {
        if (isDefinitePosterRejection(err)) {
          await deps.repo.update(act.id, { status: "failed", last_error: "poster_rejected" });
          return { status: "failed", moving_id: null, dry_run: false, telegram: "skipped", error: "poster_rejected" };
        }
        await deps.repo.update(act.id, { status: "uncertain", last_error: "poster_uncertain" });
        return { status: "uncertain", moving_id: null, dry_run: false, telegram: "skipped", error: "poster_uncertain" };
      }
    }

    // Chain check 5: read the moving back and compare it with the act. The
    // moving already exists, so a mismatch cannot be undone here — it is
    // recorded (last_error) for the admin list and the caption.
    let readback: "readback_mismatch" | "readback_unavailable" | null = null;
    if (movingId == null) {
      readback = "readback_unavailable";
    } else {
      try {
        const move = await deps.poster.getMove(movingId);
        readback = move == null ? "readback_unavailable" : checkMovingReadback(act, move) ? null : "readback_mismatch";
      } catch {
        readback = "readback_unavailable";
      }
    }
    verified = readback === null ? true : readback === "readback_mismatch" ? false : null;

    await deps.repo.update(act.id, {
      status: "posted",
      poster_moving_id: movingId,
      posted_at: deps.now().toISOString(),
      last_error: readback,
    });
  }

  const telegram = await notifyTelegram(act, movingId, deps, photoBytes);
  return { status: "posted", moving_id: movingId, dry_run: deps.dryRun, telegram, verified };
}

/** Sends the act photo to the report group. Never throws, never blocks the act. */
export async function notifyTelegram(
  act: ActRow,
  movingId: number | null,
  deps: Pick<WriteoffDeps, "telegram" | "photos" | "repo" | "buildCaption" | "linkFor" | "now">,
  photoBytes?: Uint8Array,
): Promise<"sent" | "skipped" | "failed"> {
  if (!deps.telegram) return "skipped";
  try {
    const bytes = photoBytes ?? (await deps.photos.download(act.photo_path));
    if (!bytes) throw new Error("photo_missing");
    const caption = deps.buildCaption(act, deps.linkFor(act.id), movingId);
    const messageId = await deps.telegram.send(bytes, act.photo_mime, caption);
    await deps.repo.update(act.id, {
      tg_message_id: messageId,
      tg_notified_at: deps.now().toISOString(),
      tg_attempts: act.tg_attempts + 1,
    });
    return "sent";
  } catch {
    try {
      await deps.repo.update(act.id, { tg_attempts: act.tg_attempts + 1 });
    } catch {
      /* the cron retries anyway */
    }
    return "failed";
  }
}
