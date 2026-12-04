/**
 * Verification chain for a bread write-off act, run against live Poster data
 * before anything is written (also in a dry run, so a test act proves the
 * mapping) and again after the moving is created (read-back).
 *
 *   1. spot     — our store id is a Poster spot, and the spot's name is our
 *                 store's name (guards against id drift between the systems);
 *   2. storage  — the spot has exactly one storage, it exists, is not deleted
 *                 and is named «Магазин "<store>"»;
 *   3. target   — destination storage exists, is not deleted and is named
 *                 «Списання ХЛІБА»; it differs from the source storage;
 *   4. products — every line's ingredient is present on the store storage as a
 *                 product (ingredients_type 2) counted in pieces (unit "p");
 *                 quantities are whole pieces (validated earlier, re-asserted);
 *   5. readback — the created moving is not deleted, has the act's minute
 *                 (getMove timezone=client), the same storages and the same
 *                 product_id → pieces lines, all read back as type 2.
 *
 * Checks are pure functions over fetched data; `loadChainData` does the I/O.
 */
import { posterRequest } from "./poster";
import { BREAD_WRITEOFF_STORAGE_ID, BREAD_WRITEOFF_STORAGE_NAME } from "./writeoff";

export type ChainError =
  | "spot_not_found"
  | "spot_name_mismatch"
  | "storage_unmapped"
  | "storage_not_found"
  | "storage_name_mismatch"
  | "storage_changed"
  | "destination_invalid"
  | "product_not_in_storage"
  | "unit_not_pieces"
  | "invalid_line";

export interface PosterSpotRow {
  spot_id: number | string;
  spot_name?: string;
  name?: string;
  storages?: Array<{ storage_id: number | string; storage_name?: string }>;
}
export interface PosterStorageRow {
  storage_id: number | string;
  storage_name: string;
  delete?: number | string;
}
export interface PosterLeftoverRow {
  ingredient_id: number | string;
  ingredient_unit?: string;
  ingredients_type?: number | string;
  storage_ingredient_left?: number | string;
}

export interface StorageIngredient {
  left: number;
  unit: string;
  type: string;
}

export interface ChainData {
  spots: PosterSpotRow[];
  storages: PosterStorageRow[];
}

/** Lowercase, drop «Магазин», quotes and extra spaces: «Магазин "Кварц"» ≡ «кварц». */
export function normalizeStoreName(name: string | null | undefined): string {
  return String(name ?? "")
    .toLowerCase()
    .replace(/[«»"'`ʼ’“”„]/g, " ")
    .replace(/^\s*магазин\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isDeleted(s: PosterStorageRow): boolean {
  return String(s.delete ?? "0") !== "0";
}

/** Checks 1–3. Returns the source storage id or the first failed link. */
export function checkStoreChain(
  data: ChainData,
  store: { id: number; name: string },
  opts: { expectedFromStorage?: number; toStorage?: number } = {},
): { ok: true; fromStorage: number; toStorage: number } | { ok: false; error: ChainError } {
  const toStorage = opts.toStorage ?? BREAD_WRITEOFF_STORAGE_ID;
  const spot = data.spots.find((s) => Number(s.spot_id) === store.id);
  if (!spot) return { ok: false, error: "spot_not_found" };
  if (normalizeStoreName(spot.spot_name ?? spot.name) !== normalizeStoreName(store.name)) {
    return { ok: false, error: "spot_name_mismatch" };
  }
  if (!Array.isArray(spot.storages) || spot.storages.length !== 1) return { ok: false, error: "storage_unmapped" };
  const fromStorage = Number(spot.storages[0].storage_id);
  if (!Number.isSafeInteger(fromStorage) || fromStorage <= 0) return { ok: false, error: "storage_unmapped" };

  const byId = new Map(data.storages.map((s) => [Number(s.storage_id), s]));
  const source = byId.get(fromStorage);
  if (!source || isDeleted(source)) return { ok: false, error: "storage_not_found" };
  if (normalizeStoreName(source.storage_name) !== normalizeStoreName(store.name)) {
    return { ok: false, error: "storage_name_mismatch" };
  }
  if (opts.expectedFromStorage != null && opts.expectedFromStorage !== fromStorage) {
    return { ok: false, error: "storage_changed" };
  }

  const target = byId.get(toStorage);
  if (
    !target ||
    isDeleted(target) ||
    toStorage === fromStorage ||
    normalizeStoreName(target.storage_name) !== normalizeStoreName(BREAD_WRITEOFF_STORAGE_NAME)
  ) {
    return { ok: false, error: "destination_invalid" };
  }
  return { ok: true, fromStorage, toStorage };
}

/** ingredient_id → {left, unit, type} for one storage (from storage.getStorageLeftovers). */
export function storageIngredientMap(rows: PosterLeftoverRow[]): Map<number, StorageIngredient> {
  const m = new Map<number, StorageIngredient>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const left = Number(r.storage_ingredient_left);
    m.set(Number(r.ingredient_id), {
      left: Number.isFinite(left) ? left : 0,
      unit: String(r.ingredient_unit ?? ""),
      type: String(r.ingredients_type ?? ""),
    });
  }
  return m;
}

/** Check 4: every line is a piece product present on the store storage. */
export function checkLinesInStorage(
  lines: Array<{ product_id: number; ingredient_id: number; num: number }>,
  storage: Map<number, StorageIngredient>,
): { ok: true } | { ok: false; error: ChainError; product_id: number } {
  for (const l of lines) {
    if (!Number.isSafeInteger(l.num) || l.num < 1) return { ok: false, error: "invalid_line", product_id: l.product_id };
    const ing = storage.get(l.ingredient_id);
    if (!ing || ing.type !== "2") return { ok: false, error: "product_not_in_storage", product_id: l.product_id };
    if (ing.unit !== "p") return { ok: false, error: "unit_not_pieces", product_id: l.product_id };
  }
  return { ok: true };
}

export interface PosterMoveDetail {
  moving_id: number;
  /** getMove with timezone=client: "YYYY-MM-DD HH:MM:SS" in Kyiv. */
  date: string;
  deleted: boolean;
  from_storage: number;
  to_storage: number;
  lines: Array<{ product_id: number; num: number; type: number }>;
}

/** Check 5: the moving Poster stored is exactly the act (minute, storages, lines, not deleted). */
export function checkMovingReadback(
  act: {
    moving_date: string;
    from_storage_id: number;
    to_storage_id: number;
    lines: Array<{ product_id: number; num: number }>;
  },
  move: PosterMoveDetail,
): boolean {
  if (move.deleted) return false;
  if (String(move.date).slice(0, 16) !== act.moving_date.slice(0, 16)) return false;
  if (move.from_storage !== act.from_storage_id || move.to_storage !== act.to_storage_id) return false;
  // Written with type 1, read back as 2 (производимая тех-карта) — the same
  // rule as the nightly movings' acceptance (get_move_type_mismatch).
  if (move.lines.some((l) => l.type !== 2)) return false;
  const got = new Map<number, number>();
  for (const l of move.lines) got.set(l.product_id, (got.get(l.product_id) ?? 0) + l.num);
  if (got.size !== act.lines.length) return false;
  return act.lines.every((l) => Math.abs((got.get(l.product_id) ?? -1) - l.num) < 1e-9);
}

/** Fetches spots and storages for checks 1–3. Throws when Poster cannot be read. */
export async function loadChainData(token: string): Promise<ChainData> {
  const [spots, storages] = await Promise.all([
    posterRequest<PosterSpotRow[]>("access.getSpots", {}, token),
    posterRequest<PosterStorageRow[]>("storage.getStorages", {}, token),
  ]);
  if (!Array.isArray(spots) || !Array.isArray(storages) || storages.length === 0) {
    throw new Error("poster_invalid_chain_data");
  }
  return { spots, storages };
}

/** Leftovers of one storage with unit/type (check 4). Throws when Poster cannot be read. */
export async function loadStorageIngredients(storageId: number, token: string): Promise<Map<number, StorageIngredient>> {
  const rows = await posterRequest<PosterLeftoverRow[]>(
    "storage.getStorageLeftovers",
    { storage_id: String(storageId), zero_leftovers: "true" },
    token,
  );
  if (!Array.isArray(rows)) throw new Error("poster_invalid_leftovers");
  return storageIngredientMap(rows);
}
