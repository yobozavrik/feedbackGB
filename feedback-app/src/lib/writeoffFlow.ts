/**
 * Request-level flow for bread write-off acts: new submission and retry.
 * Routes stay thin; this module glues access, catalog, DB and the engine.
 */
import { randomUUID } from "node:crypto";
import { getWriteoffCatalog, writeoffCatalogMap } from "./writeoff";
import {
  checkLinesInStorage,
  checkStoreChain,
  loadChainData,
  loadStorageIngredients,
  type ChainError,
  type StorageIngredient,
} from "./writeoffChecks";
import {
  actCodeFor,
  computeLines,
  kyivMovingDate,
  photoPathFor,
  POST_ATTEMPT_ERRORS,
  processAct,
  readRoute,
  type ActRow,
  type ActStatus,
  type ProcessResult,
} from "./writeoffService";
import {
  buildWriteoffDeps,
  cancelActRow,
  claimAct,
  findActBy,
  insertAct,
  openActsOfStore,
  updateAct,
  uploadActPhoto,
} from "./writeoffRuntime";
import { actSourceFor, type ParsedSubmission, type WriteoffActor } from "./writeoffAccess";

type Db = any;

export interface FlowResult {
  status: number;
  body: Record<string, unknown>;
}

function fail(status: number, error: string, extra: Record<string, unknown> = {}): FlowResult {
  return { status, body: { error, ...extra } };
}

/** Client-facing view of an act (no storage paths, no internal ids). */
export function actPayload(act: ActRow, result?: ProcessResult): Record<string, unknown> {
  const status = result?.status ?? act.status;
  return {
    act_id: act.id,
    act_code: act.act_code,
    status,
    moving_id: result ? result.moving_id : act.poster_moving_id,
    dry_run: result ? result.dry_run : act.dry_run,
    telegram: result?.telegram ?? (act.tg_notified_at ? "sent" : "skipped"),
    // Read-back of the Poster moving: true = matches the act, false = differs.
    verified: result?.verified ?? (act.status === "posted" && !act.dry_run && act.poster_moving_id != null
      ? act.last_error === "readback_mismatch" || act.last_error === "route_not_unique"
        ? false
        : act.last_error === "readback_unavailable" ? null : true
      : null),
    // A fresh result speaks for itself: a posted retry must not show the
    // previous attempt's error.
    last_error: result ? (result.error ?? result.acceptance ?? null) : act.last_error,
    total_qty: act.total_qty,
    positions: act.lines.length,
    over_stock_count: act.over_stock_count,
    created_at: act.created_at,
  };
}

/**
 * Chain checks 1–4 against live Poster data (see writeoffChecks). Runs before
 * a new act is stored and again before every retry, so nothing is ever posted
 * to a storage or with a product that no longer matches. Poster unreadable →
 * 502 (nothing was written, the client may simply try again).
 */
async function verifyChain(
  token: string,
  store: { id: number; name: string },
  lines: Array<{ product_id: number; ingredient_id: number; num: number }> | null,
  expected?: { fromStorage: number; toStorage: number },
): Promise<
  | {
      ok: true;
      fromStorage: number;
      toStorage: number;
      ingredients: Map<number, StorageIngredient>;
      leftovers: Map<number, number>;
    }
  | { ok: false; flow: FlowResult }
> {
  let data;
  try {
    data = await loadChainData(token);
  } catch {
    return { ok: false, flow: fail(502, "poster_unavailable") };
  }
  const chain = checkStoreChain(data, store, {
    expectedFromStorage: expected?.fromStorage,
    toStorage: expected?.toStorage,
  });
  if (!chain.ok) return { ok: false, flow: fail(409, chain.error) };

  let ingredients;
  try {
    ingredients = await loadStorageIngredients(chain.fromStorage, token);
  } catch {
    return { ok: false, flow: fail(502, "poster_unavailable") };
  }
  if (lines) {
    const linesOk = checkLinesInStorage(lines, ingredients);
    if (!linesOk.ok) return { ok: false, flow: chainFail(linesOk.error, linesOk.product_id) };
  }
  const leftovers = new Map<number, number>();
  for (const [id, ing] of ingredients) leftovers.set(id, ing.left);
  return { ok: true, fromStorage: chain.fromStorage, toStorage: chain.toStorage, ingredients, leftovers };
}

function chainFail(error: ChainError, productId?: number): FlowResult {
  return fail(409, error, productId != null ? { product_id: productId } : {});
}

const STALE_POSTING_MS = 10 * 60_000;
const RETRY_PAUSE_MS = 60_000;

function resultToFlow(act: ActRow, result: ProcessResult): FlowResult {
  if (result.status === "posted") return { status: 200, body: { ok: true, ...actPayload(act, result) } };
  // failed = Poster said no (retry safe); uncertain = outcome unknown (retry looks it up first)
  return { status: 502, body: { ok: false, error: result.error ?? "poster_unavailable", ...actPayload(act, result) } };
}

function mapThrown(err: unknown): FlowResult {
  const code = err instanceof Error ? err.message : "";
  if (code === "not_installed") return fail(503, "not_installed");
  return fail(500, "db_error");
}

/**
 * Retry of an existing act (same client_submission_id, or «Повторити» from
 * «Мої акти»). `photo` re-uploads the picture to the same path — used when the
 * client resends the whole form.
 */
export async function retryAct(
  db: Db,
  token: string,
  actor: WriteoffActor,
  act: ActRow,
  photo?: { bytes: Uint8Array; mime: string },
): Promise<FlowResult> {
  try {
    if (act.created_by !== actor.uid && !actor.isAdmin) return fail(403, "forbidden");
    const store = actor.stores.find((s) => s.id === act.store_id);
    if (!store) return fail(403, "forbidden");

    if (act.status === "posted") return { status: 200, body: { ok: true, duplicate: true, ...actPayload(act) } };
    if (act.status === "cancelled") return fail(409, "cancelled", actPayload(act));
    // A request that died mid-flight leaves `posting`; after 10 min it is
    // handled like an unknown outcome (route read first), not left hanging
    // until the nightly maintenance.
    const sinceChange = Date.now() - Date.parse(act.updated_at ?? act.created_at);
    if (act.status === "posting" && !(sinceChange > STALE_POSTING_MS)) return fail(409, "in_progress", actPayload(act));
    // "Not created" needs two route reads at least a minute apart: the first
    // ran right after the failed POST, this retry is the second.
    if (POST_ATTEMPT_ERRORS.has(act.last_error ?? "") && sinceChange < RETRY_PAUSE_MS) {
      return fail(409, "retry_too_soon", {
        ...actPayload(act),
        retry_after_s: Math.ceil((RETRY_PAUSE_MS - sinceChange) / 1000),
      });
    }

    const claimFrom = act.status as ActStatus;
    const previous: ActStatus = act.status === "posting" ? "uncertain" : (act.status as ActStatus);
    // The picture never reached storage on the first attempt: re-upload it now
    // (same path) or refuse — Poster must never get an act without its photo.
    const needsPhoto = act.last_error === "photo_upload_failed";
    if (needsPhoto && (!photo || photo.mime !== act.photo_mime)) {
      return fail(409, "photo_missing", actPayload(act));
    }
    // Same chain as a new act, pinned to the storages stored on the act: if
    // the spot's storage changed meanwhile, the retry is refused, not re-routed.
    const chain = await verifyChain(token, store, act.lines, {
      fromStorage: act.from_storage_id,
      toStorage: act.to_storage_id,
    });
    if (!chain.ok) return { status: chain.flow.status, body: { ...chain.flow.body, ...actPayload(act) } };
    if (!(await claimAct(db, act, claimFrom))) return fail(409, "in_progress", actPayload(act));

    if (needsPhoto && photo && !(await uploadActPhoto(db, act.photo_path, photo.bytes, photo.mime))) {
      await updateAct(db, act.id, { status: previous, last_error: "photo_upload_failed" });
      return fail(503, "photo_storage_failed", actPayload(act));
    }

    const deps = buildWriteoffDeps(db, token, store.name);
    const claimed: ActRow = { ...act, status: "posting", attempts: act.attempts + 1 };
    const result = await processAct(claimed, previous, deps, photo?.mime === act.photo_mime ? photo.bytes : undefined);
    return resultToFlow(claimed, result);
  } catch (err) {
    return mapThrown(err);
  }
}

/**
 * «Скасувати» an act that has no moving: `failed` (Poster rejected it, or the
 * photo never got stored), or — admin only — `uncertain` stopped on a route
 * conflict after the admin sorted it out in Poster. Before cancelling, the
 * route is read: if Poster has this act's moving after all, it is refused.
 */
export async function cancelAct(db: Db, actor: WriteoffActor, act: ActRow, token?: string): Promise<FlowResult> {
  try {
    if (act.created_by !== actor.uid && !actor.isAdmin) return fail(403, "forbidden");
    const store = actor.stores.find((s) => s.id === act.store_id);
    if (!store) return fail(403, "forbidden");
    if (act.status === "cancelled") return { status: 200, body: { ok: true, ...actPayload(act) } };
    const adminConflict = actor.isAdmin && act.status === "uncertain" && act.last_error === "route_conflict";
    if (act.status !== "failed" && !adminConflict) return fail(409, "not_cancellable", actPayload(act));
    if (token && !act.dry_run) {
      let exists: boolean;
      try {
        const route = await readRoute(act, buildWriteoffDeps(db, token, store.name).poster);
        exists = route.some((m) => m.exact);
      } catch {
        return fail(502, "poster_unavailable", actPayload(act));
      }
      if (exists) return fail(409, "moving_exists", actPayload(act));
    }
    if (!(await cancelActRow(db, act.id, actor.uid, act.status as "failed" | "uncertain"))) return fail(409, "in_progress", actPayload(act));
    return { status: 200, body: { ok: true, ...actPayload({ ...act, status: "cancelled" }) } };
  } catch (err) {
    return mapThrown(err);
  }
}

function insertRowOf(act: ActRow): Parameters<typeof insertAct>[1] {
  return {
    id: act.id,
    act_code: act.act_code,
    store_id: act.store_id,
    from_storage_id: act.from_storage_id,
    to_storage_id: act.to_storage_id,
    created_by: act.created_by,
    source: act.source,
    client_submission_id: act.client_submission_id,
    status: act.status,
    dry_run: act.dry_run,
    moving_date: act.moving_date,
    lines: act.lines,
    total_qty: act.total_qty,
    over_stock_count: act.over_stock_count,
    photo_path: act.photo_path,
    photo_mime: act.photo_mime,
    tg_attempts: act.tg_attempts,
    attempts: act.attempts,
  };
}

/** New act: catalog check → leftovers → insert → photo → Poster → Telegram. */
export async function submitAct(
  db: Db,
  token: string,
  actor: WriteoffActor,
  sub: ParsedSubmission,
  now = new Date(),
): Promise<FlowResult> {
  try {
    const source = actSourceFor(actor, sub.storeId);
    if (!source) return fail(403, "forbidden");
    const store = actor.stores.find((s) => s.id === sub.storeId)!;

    const existing = await findActBy(db, "client_submission_id", sub.csid);
    if (existing) return retryAct(db, token, actor, existing, sub.photo);

    // An unresolved act of this store blocks a new one (it may still become a
    // moving): finish it in «Мої акти» first.
    const open = await openActsOfStore(db, sub.storeId);
    if (open.length > 0) return fail(409, "open_act_exists", { open_acts: open });

    let catalog;
    try {
      catalog = writeoffCatalogMap(await getWriteoffCatalog(token));
    } catch {
      return fail(502, "poster_unavailable");
    }
    // Chain checks 1–3 (spot → store storage → «Списання ХЛІБА») and the
    // store storage's ingredients; then lines are built and checked (4).
    const chain = await verifyChain(token, store, null);
    if (!chain.ok) return chain.flow;
    const fromStorage = chain.fromStorage;

    const computed = computeLines(sub.items, catalog, chain.leftovers);
    if ("error" in computed) return fail(422, computed.error);
    const lines = computed.lines;
    const linesOk = checkLinesInStorage(lines, chain.ingredients);
    if (!linesOk.ok) return chainFail(linesOk.error, linesOk.product_id);

    // Route of the day before anything is stored: a moving store → 54 already
    // in Poster today (by hand or from the app) stops the act — a second
    // write-off a day only with an admin's explicit confirmation.
    const movingDate = kyivMovingDate(now);
    const deps = buildWriteoffDeps(db, token, store.name);
    let route;
    try {
      route = await readRoute(
        { moving_date: movingDate, from_storage_id: fromStorage, to_storage_id: chain.toStorage, lines },
        deps.poster,
      );
    } catch {
      return fail(502, "poster_unavailable");
    }
    const allowForeign = route.length > 0 && actor.isAdmin && sub.confirmSecond;
    if (route.length > 0 && !allowForeign) {
      return fail(409, "route_has_moving_today", {
        existing: route.map((m) => ({ moving_id: m.moving_id, time: m.date.slice(11, 16), qty: m.qty, act_code: m.act_code })),
        can_confirm: actor.isAdmin,
      });
    }

    const id = randomUUID();
    const act: ActRow = {
      id,
      act_code: actCodeFor(id),
      store_id: sub.storeId,
      from_storage_id: fromStorage,
      to_storage_id: chain.toStorage,
      created_by: actor.uid,
      source,
      client_submission_id: sub.csid,
      status: "posting",
      dry_run: false,
      moving_date: movingDate,
      poster_moving_id: null,
      lines,
      total_qty: lines.reduce((acc, l) => acc + l.num, 0),
      over_stock_count: lines.filter((l) => l.over_stock).length,
      photo_path: photoPathFor(sub.storeId, movingDate, id, sub.photo.mime),
      photo_mime: sub.photo.mime,
      photo_deleted_at: null,
      tg_message_id: null,
      tg_notified_at: null,
      tg_attempts: 0,
      attempts: 1,
      last_error: null,
      created_at: now.toISOString(),
      posted_at: null,
    };

    const inserted = await insertAct(db, insertRowOf(act));
    if (inserted === "duplicate") {
      // Parallel request with the same id won the race — or (migration 063)
      // another act of this store got in first: one open act per store.
      const winner = await findActBy(db, "client_submission_id", sub.csid);
      if (winner) return fail(409, "in_progress", actPayload(winner));
      return fail(409, "open_act_exists", { open_acts: await openActsOfStore(db, sub.storeId) });
    }

    // The photo is stored BEFORE Poster: no moving ever exists without it.
    if (!(await uploadActPhoto(db, act.photo_path, sub.photo.bytes, sub.photo.mime))) {
      await updateAct(db, act.id, { status: "failed", last_error: "photo_upload_failed" });
      return fail(503, "photo_storage_failed", actPayload({ ...act, status: "failed" }));
    }

    const result = await processAct(act, "new", deps, sub.photo.bytes, { allowForeign });
    return resultToFlow(act, result);
  } catch (err) {
    return mapThrown(err);
  }
}
