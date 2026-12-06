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
  /** Last change of the row (attempt time for the 60 s retry pause). */
  updated_at?: string;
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
  /** As getMoves shows it: account timezone, observed +1 h vs Kyiv — compare the day only. */
  date: string;
  from_storage: number;
  to_storage: number;
  deleted: boolean;
  /** Poster comment (our movings carry «акт XXXXXXXX»). */
  comment?: string;
}

export interface WriteoffDeps {
  repo: {
    update(id: string, patch: ActPatch): Promise<void>;
    /** Fresh row (receipt check after the final update). */
    read(id: string): Promise<ActRow | null>;
    /** act_code of ANOTHER act already holding this Poster moving, else null. */
    movingTakenBy(movingId: number, exceptActId: string): Promise<string | null>;
  };
  photos: {
    download(path: string): Promise<Uint8Array | null>;
  };
  poster: {
    /** storage.createMoving → moving id. Throws PosterApiError. */
    createMoving(body: Record<string, string>): Promise<number | null>;
    /** storage.getMoves for one Kyiv day (dateFrom = dateTo = that day). */
    listMoves(day: string): Promise<PosterMoveSummary[]>;
    /** storage.getMove (timezone=client) → date, storages, typed lines, deleted flag. */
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
  /**
   * Name of the act's author (users.full_name) for the Poster comment: the
   * moving itself is made with the owner's Poster token, so the comment is the
   * only place Poster shows who wrote the bread off. null = unknown.
   */
  authorName?(userId: string): Promise<string | null>;
  storeName: string;
  now(): Date;
}

export interface ProcessResult {
  status: ActStatus;
  moving_id: number | null;
  dry_run: boolean;
  telegram: "sent" | "skipped" | "failed";
  /** Short machine code for the client when status is not `posted`. */
  error?: "poster_rejected" | "poster_uncertain" | "check_failed" | "route_conflict" | "dry_run_blocked";
  /**
   * Read-back of the created moving (chain check 5): true = Poster holds
   * exactly this act, false = it differs, null = not checked (dry run) or
   * Poster could not be read back.
   */
  verified?: boolean | null;
  /**
   * Why a posted act is not verified (stored as last_error, except the
   * receipt which is only logged and reported): null = accepted.
   */
  acceptance?: "readback_mismatch" | "readback_unavailable" | "route_not_unique" | "receipt_mismatch" | null;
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
export function buildMovingComment(
  storeName: string,
  actCode: string,
  link: string | null,
  author: string | null = null,
): string {
  let base = `Списання хлібу · ${storeName.slice(0, 60)} · акт ${actCode}`;
  // «·» separates the fields, so keep it (and line breaks) out of the name.
  const who = (author ?? "").replace(/[·\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  if (who) base += ` · автор: ${who}`;
  return link ? `${base} · фото: ${link}` : base;
}

export function movingBody(act: ActRow, comment: string): Record<string, string> {
  const body: Record<string, string> = {
    "moving[date]": act.moving_date,
    // Field names as in Poster's own request example (moving[from_storage]).
    // The docs table says from_storage_id, but Poster answers
    // {"error":34,"message":"from_storage is empty"} to that (checked live
    // 2026-12-04 with non-existent storages, nothing was created).
    "moving[from_storage]": String(act.from_storage_id),
    "moving[to_storage]": String(act.to_storage_id),
    "moving[comment]": comment,
  };
  // Lines go by product_id in pieces. Write-side type codes differ from the
  // read side: createMoving takes 1 = товар / тех.карта / полуфабрикат
  // (4 = ингредиент, 5 = модификатор); getMove then reports bread as 2
  // (производимая тех-карта). Sending 2 here is not a product.
  act.lines.forEach((l, i) => {
    body[`ingredient[${i}][id]`] = String(l.product_id);
    body[`ingredient[${i}][type]`] = "1";
    body[`ingredient[${i}][num]`] = String(l.num);
  });
  return body;
}

/** One active moving on an act's route (store storage → «Списання ХЛІБА») that day. */
export interface RouteMove {
  moving_id: number;
  /** From getMove with timezone=client: "YYYY-MM-DD HH:MM:SS". */
  date: string;
  /** Pieces in the moving. */
  qty: number;
  /** Our act code when the Poster comment carries one; null = made by hand in Poster. */
  act_code: string | null;
  /**
   * This act's moving: its code in the Poster comment (when the act has one)
   * and identical content — same minute, storages, type 2, product → pieces.
   */
  exact: boolean;
}

const ACT_CODE_IN_COMMENT = /акт ([0-9A-F]{8})/;
const MAX_ROUTE_MOVES = 20;

/**
 * Reads the act's route for its Kyiv day (as the nightly Poster movings: "read before / after
 * every write"): every moving store storage → 54 that getMoves lists, each
 * re-read with getMove(timezone=client) — getMoves shows times shifted by the
 * account timezone and has no delete flag. A moving Poster no longer knows
 * (error 32 after deletion) or marks deleted is skipped. Throws when Poster
 * cannot be read: callers then stop, never write blind.
 */
export async function readRoute(
  act: Pick<ActRow, "moving_date" | "from_storage_id" | "to_storage_id" | "lines"> & { act_code?: string },
  poster: Pick<WriteoffDeps["poster"], "listMoves" | "getMove">,
): Promise<RouteMove[]> {
  const day = act.moving_date.slice(0, 10);
  const nextDay = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const listed = (await poster.listMoves(day)).filter(
    (m) =>
      !m.deleted &&
      (String(m.date).startsWith(day) || String(m.date).startsWith(nextDay)) &&
      Number(m.from_storage) === act.from_storage_id &&
      Number(m.to_storage) === act.to_storage_id,
  );
  if (listed.length > MAX_ROUTE_MOVES) throw new Error("route_too_many_moves");
  const out: RouteMove[] = [];
  for (const m of listed) {
    const move = await poster.getMove(m.moving_id);
    if (!move || move.deleted || !move.date.startsWith(day)) continue;
    const actCode = ACT_CODE_IN_COMMENT.exec(m.comment ?? "")?.[1] ?? null;
    out.push({
      moving_id: m.moving_id,
      date: move.date,
      qty: move.lines.reduce((acc, l) => acc + l.num, 0),
      act_code: actCode,
      exact:
        (act.act_code == null || actCode === act.act_code) &&
        move.moving_id === m.moving_id &&
        checkMovingReadback(act, move),
    });
  }
  return out;
}

/** The moving of `act` if Poster already has it (exactly one identical moving), else null. */
export async function findExistingMoving(act: ActRow, poster: WriteoffDeps["poster"]): Promise<number | null> {
  const exact = (await readRoute(act, poster)).filter((m) => m.exact);
  return exact.length === 1 ? exact[0].moving_id : null;
}

/** last_error codes left by an attempt that sent (or may have sent) a POST to Poster. */
export const POST_ATTEMPT_ERRORS = new Set(["poster_rejected", "poster_uncertain", "stuck_posting"]);

/** How long the author's name may take before the moving goes without it. */
export const AUTHOR_LOOKUP_TIMEOUT_MS = 3_000;

/**
 * The author's name for the comment, or null. Never throws and never waits
 * longer than AUTHOR_LOOKUP_TIMEOUT_MS: a hung users read must not hold the
 * write-off (the act code in the comment still ties the moving to the act).
 */
async function lookupAuthor(deps: WriteoffDeps, userId: string): Promise<string | null> {
  if (!deps.authorName) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), AUTHOR_LOOKUP_TIMEOUT_MS);
  });
  try {
    const lookup = Promise.resolve()
      .then(() => deps.authorName!(userId))
      .catch(() => null);
    return await Promise.race([lookup, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export interface ProcessOptions {
  /**
   * The route already had movings this day and an admin confirmed a second
   * write-off at submit time; such movings then do not stop the act.
   */
  allowForeign?: boolean;
}

// ------------------------------------------------------------- engine ------

/**
 * Runs one claimed act (status already `posting`) to a final state, with the
 * same ring of reads as the nightly Poster movings:
 *   before the POST  — route read: our identical moving → adopt (no POST);
 *                      more than one, or a foreign moving → stop, operator;
 *   the POST         — exactly one createMoving; only success:1 + id > 0 counts;
 *   after a failure  — route read again: the moving exists after all → adopt;
 *   after the POST   — getMove (id, minute, storages, lines, type 2, not
 *                      deleted) + route read (exactly one moving, it is ours);
 *   receipt          — the stored row is read back (posted, same moving id).
 */
export async function processAct(
  act: ActRow,
  previous: ActStatus | "new",
  deps: WriteoffDeps,
  photoBytes?: Uint8Array,
  opts: ProcessOptions = {},
): Promise<ProcessResult> {
  let movingId: number | null = null;
  let verified: boolean | null = null;
  let acceptance: ProcessResult["acceptance"] = null;

  const stop = async (
    status: "failed" | "uncertain",
    error: NonNullable<ProcessResult["error"]>,
  ): Promise<ProcessResult> => {
    await deps.repo.update(act.id, { status, last_error: error });
    return { status, moving_id: null, dry_run: false, telegram: "skipped", error };
  };

  if (deps.dryRun) {
    // A real attempt may already have written to Poster: a dry run must not
    // paper over it with «posted (dry)». Only never-attempted acts pass.
    if (previous !== "new" && act.last_error !== "photo_upload_failed") {
      await deps.repo.update(act.id, { status: previous === "failed" ? "failed" : "uncertain" });
      return {
        status: previous === "failed" ? "failed" : "uncertain",
        moving_id: null,
        dry_run: true,
        telegram: "skipped",
        error: "dry_run_blocked",
      };
    }
    await deps.repo.update(act.id, {
      status: "posted",
      dry_run: true,
      poster_moving_id: null,
      posted_at: deps.now().toISOString(),
      last_error: null,
    });
  } else {
    // 1. Route before the write.
    let route: RouteMove[];
    try {
      route = await readRoute(act, deps.poster);
    } catch {
      return stop(previous === "uncertain" ? "uncertain" : "failed", "check_failed");
    }
    const exact = route.filter((m) => m.exact);
    const foreign = route.filter((m) => !m.exact);
    if (exact.length > 1) return stop("uncertain", "route_conflict");

    if (exact.length === 1) {
      // 2a. Already in Poster (an earlier attempt went through): adopt, no
      // POST. Other movings on the route do not block adopting our own one
      // (they are flagged by the acceptance below), otherwise an admin's
      // confirmed second write-off could never be finished on retry.
      if (await deps.repo.movingTakenBy(exact[0].moving_id, act.id)) return stop("uncertain", "route_conflict");
      movingId = exact[0].moving_id;
    } else if (foreign.length > 0 && !opts.allowForeign) {
      // About to write while the route holds a moving that is not this act's.
      return stop("uncertain", "route_conflict");
    } else {
      // 2b. Exactly one POST.
      // Unknown or slow author must not block the write-off: the act code still ties it to us.
      const author = await lookupAuthor(deps, act.created_by);
      const comment = buildMovingComment(deps.storeName, act.act_code, deps.linkFor(act.id), author);
      let failure: { status: "failed" | "uncertain"; error: "poster_rejected" | "poster_uncertain" } | null = null;
      try {
        movingId = await deps.poster.createMoving(movingBody(act, comment));
        // `{"success":0,"response":null}` or no id: outcome unknown.
        if (movingId == null) failure = { status: "uncertain", error: "poster_uncertain" };
      } catch (err) {
        failure = isDefinitePosterRejection(err)
          ? { status: "failed", error: "poster_rejected" }
          : { status: "uncertain", error: "poster_uncertain" };
      }
      if (failure) {
        // 3. First read after a failed POST: did the moving appear anyway?
        try {
          const after = (await readRoute(act, deps.poster)).filter((m) => m.exact);
          if (after.length === 1 && !(await deps.repo.movingTakenBy(after[0].moving_id, act.id))) {
            movingId = after[0].moving_id;
          } else {
            return stop(failure.status, failure.error);
          }
        } catch {
          return stop("uncertain", "poster_uncertain");
        }
      }
    }

    // 4. Acceptance of the moving (read-back) and of the route.
    let readback: "readback_mismatch" | "readback_unavailable" | "route_not_unique" | null = null;
    try {
      const move = await deps.poster.getMove(movingId!);
      if (move == null) {
        readback = "readback_unavailable";
      } else if (move.moving_id !== movingId || !checkMovingReadback(act, move)) {
        readback = "readback_mismatch";
      } else {
        const after = await readRoute(act, deps.poster);
        const mine = after.filter((m) => m.moving_id === movingId && m.exact);
        const otherExact = after.filter((m) => m.exact && m.moving_id !== movingId);
        const otherForeign = after.filter((m) => !m.exact && m.moving_id !== movingId);
        if (mine.length !== 1 || otherExact.length > 0 || (otherForeign.length > 0 && !opts.allowForeign)) {
          readback = "route_not_unique";
        }
      }
    } catch {
      readback = "readback_unavailable";
    }
    verified = readback === null ? true : readback === "readback_unavailable" ? null : false;

    await deps.repo.update(act.id, {
      status: "posted",
      poster_moving_id: movingId,
      posted_at: deps.now().toISOString(),
      last_error: readback,
    });

    acceptance = readback;
    // 5. Receipt: the stored row says what we just wrote.
    try {
      const stored = await deps.repo.read(act.id);
      if (!stored || stored.status !== "posted" || stored.poster_moving_id !== movingId) {
        console.error(`[writeoff] receipt mismatch act=${act.act_code} moving=${movingId}`);
        verified = false;
        acceptance = "receipt_mismatch";
      }
    } catch {
      console.error(`[writeoff] receipt unreadable act=${act.act_code} moving=${movingId}`);
    }
  }

  const telegram = await notifyTelegram(act, movingId, deps, photoBytes);
  return { status: "posted", moving_id: movingId, dry_run: deps.dryRun, telegram, verified, acceptance };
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
