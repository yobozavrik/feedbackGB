import { posterRequest } from "./poster";
import { formatProductUnitUk } from "./productUnits";

/** One product line in a store stock snapshot (finished products, not raw ingredients). */
export interface StockItem {
  product_id: number;
  name: string;
  /** Localized unit label (кг/г/л/мл/шт) or null when unknown. */
  unit: string | null;
  quantity: number;
}

export interface StockCategory {
  category_id: string;
  category_name: string;
  items: StockItem[];
}

export type StockStatus = "ok" | "storage_unmapped" | "poster_unavailable";

export interface StoreStockSnapshot {
  store_id: number;
  storage_id: number | null;
  /** ISO timestamp of when the leftovers were read from Poster. */
  taken_at: string;
  status: StockStatus;
  categories: StockCategory[];
  total_items: number;
  total_in_stock: number;
}

// --- Poster raw shapes (only the fields we rely on) ---
type PProduct = {
  product_id: string | number;
  product_name: string;
  menu_category_id?: string | number;
  ingredient_id?: string | number;
};
type PCategory = { category_id: string | number; category_name: string; category_hidden?: string | number };
type PSpot = { spot_id: string | number; storages?: { storage_id: string | number }[] };
type PLeftover = { ingredient_id: string | number; storage_ingredient_left: string; ingredient_unit: string };

const NO_CATEGORY = "__none";

/**
 * Menu categories never shown in stock (business decision). Hidden categories
 * (category_hidden=1) are excluded automatically in addition to these.
 */
export const EXCLUDED_CATEGORY_IDS = new Set<string>([
  "33", // Верховода
]);

/**
 * Stores left out of «Залишки» entirely (business decision 2026-12-05): no
 * 15:00 cut, not offered in the store picker, no stock reads, and their
 * sellers get no «Залишки готові» notification unless they also have a
 * store that is in. Write-offs are not affected.
 */
export const STOCK_EXCLUDED_STORE_IDS = new Set<number>([
  24, // Берегомет — no single Poster storage
]);

export function isStockExcludedStore(storeId: number): boolean {
  return STOCK_EXCLUDED_STORE_IDS.has(storeId);
}

/**
 * Resolves the single storage backing a store (spot). Returns null when the
 * mapping is missing or ambiguous (more than one storage), per
 * POSTER_STORE_STORAGE_REFERENCE rules.
 */
export async function resolveStorageId(storeId: number, token: string): Promise<number | null> {
  const spots = await posterRequest<PSpot[]>("access.getSpots", {}, token);
  if (!Array.isArray(spots)) return null;
  const spot = spots.find((s) => Number(s.spot_id) === storeId);
  if (!spot || !Array.isArray(spot.storages) || spot.storages.length !== 1) return null;
  const storageId = Number(spot.storages[0].storage_id);
  return Number.isSafeInteger(storageId) && storageId > 0 ? storageId : null;
}

/** Catalog shared across stores for a cron run (avoids re-fetching per store). */
export interface PosterCatalog {
  products: PProduct[];
  categories: PCategory[];
}

// The menu catalog (menu.getProducts is ~3 MB) changes rarely, so cache it
// briefly in-process. This avoids re-fetching it from Poster on every
// on-demand snapshot open. Leftovers are never cached (always fresh).
const CATALOG_TTL_MS = 10 * 60 * 1000;
let catalogCache: { at: number; data: PosterCatalog } | null = null;

export async function loadPosterCatalog(token: string, useCache = true): Promise<PosterCatalog> {
  if (useCache && catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) {
    return catalogCache.data;
  }
  const [products, categories] = await Promise.all([
    posterRequest<PProduct[]>("menu.getProducts", {}, token),
    posterRequest<PCategory[]>("menu.getCategories", {}, token),
  ]);
  // A malformed or empty menu must not be cached: it would show «no products»
  // (status ok) to every store for 10 minutes. Treat it as Poster unavailable.
  if (!Array.isArray(products) || products.length === 0 || !Array.isArray(categories)) {
    throw new Error("poster_invalid_catalog");
  }
  const data: PosterCatalog = { products, categories };
  catalogCache = { at: Date.now(), data };
  return data;
}

/**
 * Builds a per-store snapshot of finished-product leftovers grouped by menu
 * category, in pieces/kilograms. Raw ingredients are excluded by construction:
 * we start from the product menu (menu.getProducts) and only attach the storage
 * quantity that sits on each product's ingredient_id.
 *
 * Pass `catalog` to reuse menu.getProducts/getCategories across many stores.
 */
export async function buildStoreStockSnapshot(
  storeId: number,
  token: string,
  catalog?: PosterCatalog,
): Promise<StoreStockSnapshot> {
  const takenAt = new Date().toISOString();

  let storageId: number | null;
  try {
    storageId = await resolveStorageId(storeId, token);
  } catch {
    return empty(storeId, null, takenAt, "poster_unavailable");
  }
  if (storageId == null) return empty(storeId, null, takenAt, "storage_unmapped");

  let products: PProduct[];
  let categories: PCategory[];
  let leftovers: PLeftover[];
  try {
    const cat = catalog ?? (await loadPosterCatalog(token));
    products = cat.products;
    categories = cat.categories;
    leftovers = await posterRequest<PLeftover[]>(
      "storage.getStorageLeftovers",
      { storage_id: String(storageId), zero_leftovers: "true" },
      token,
    );
    // Not an array = broken answer; showing every product as 0 would look real.
    if (!Array.isArray(leftovers)) throw new Error("poster_invalid_leftovers");
  } catch {
    return empty(storeId, storageId, takenAt, "poster_unavailable");
  }

  const leftById = new Map<string, PLeftover>();
  for (const l of leftovers) {
    leftById.set(String(l.ingredient_id), l);
  }
  const catName = new Map<string, string>();
  for (const c of categories) catName.set(String(c.category_id), c.category_name);

  // Excluded = business exclusions (e.g. Верховода) plus hidden categories.
  const excluded = new Set(EXCLUDED_CATEGORY_IDS);
  for (const c of categories) {
    if (String(c.category_hidden) === "1") excluded.add(String(c.category_id));
  }

  const byCat = new Map<string, StockCategory>();
  let total = 0;
  let inStock = 0;

  for (const p of products) {
    const cid = p.menu_category_id != null ? String(p.menu_category_id) : NO_CATEGORY;
    if (excluded.has(cid)) continue;

    // Only products with a storage link can carry a leftover. This also keeps
    // raw ingredients out: they are not in the product menu at all.
    const ing = p.ingredient_id != null ? String(p.ingredient_id) : null;
    if (!ing || ing === "0") continue;

    const l = leftById.get(ing);
    const rawQty = l ? Number(l.storage_ingredient_left) : 0;
    const quantity = Number.isFinite(rawQty) ? rawQty : 0;
    const unit = l ? formatProductUnitUk(l.ingredient_unit) : null;

    let cat = byCat.get(cid);
    if (!cat) {
      cat = { category_id: cid, category_name: catName.get(cid) ?? "Без категорії", items: [] };
      byCat.set(cid, cat);
    }
    cat.items.push({ product_id: Number(p.product_id), name: p.product_name, unit, quantity });
    total += 1;
    if (quantity > 0) inStock += 1;
  }

  const cats = [...byCat.values()].sort((a, b) =>
    a.category_name.localeCompare(b.category_name, "uk"),
  );
  for (const c of cats) c.items.sort((a, b) => a.name.localeCompare(b.name, "uk"));

  return {
    store_id: storeId,
    storage_id: storageId,
    taken_at: takenAt,
    status: "ok",
    categories: cats,
    total_items: total,
    total_in_stock: inStock,
  };
}

function empty(
  storeId: number,
  storageId: number | null,
  takenAt: string,
  status: StockStatus,
): StoreStockSnapshot {
  return {
    store_id: storeId,
    storage_id: storageId,
    taken_at: takenAt,
    status,
    categories: [],
    total_items: 0,
    total_in_stock: 0,
  };
}

// --- Seller store access (home store + active replacement permissions) ---
export interface SellerStore {
  id: number;
  name: string;
  kind: "home" | "replacement";
}

type SupabaseLike = {
  from: (table: string) => any;
};

/**
 * Stores a seller may view stock for: their home store plus active replacement
 * permissions. Admins are handled by the caller (they may view any store).
 */
export async function getSellerStores(
  supabase: SupabaseLike,
  uid: string,
): Promise<SellerStore[] | null> {
  const [{ data: user, error: userError }, { data: permissions, error: permError }, { data: stores, error: storeError }] =
    await Promise.all([
      supabase.from("users").select("id, store_id, role, is_active").eq("id", uid).maybeSingle(),
      supabase.from("seller_store_permissions").select("store_id").eq("seller_id", uid).is("revoked_at", null),
      supabase.from("v_stores").select("id, name"),
    ]);
  if (userError || permError || storeError || !user || !user.is_active) return null;

  const storesById = new Map<number, string>(
    (stores ?? []).map((s: { id: number; name: string }) => [s.id, s.name]),
  );
  const result: SellerStore[] = [];
  const homeId = user.store_id as number | null;
  if (homeId != null && storesById.has(homeId)) {
    result.push({ id: homeId, name: storesById.get(homeId)!, kind: "home" });
  }
  for (const row of (permissions ?? []) as { store_id: number }[]) {
    if (row.store_id !== homeId && storesById.has(row.store_id)) {
      result.push({ id: row.store_id, name: storesById.get(row.store_id)!, kind: "replacement" });
    }
  }
  result.sort((a, b) => a.name.localeCompare(b.name, "uk"));
  return result;
}
