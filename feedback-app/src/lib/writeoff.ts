import { loadPosterCatalog } from "./stock";
import { posterRequest } from "./poster";
import { isWriteoffProductHidden } from "./writeoffHidden";

/** Categories offered for bread write-off: Крафтовий хліб (36), Пиріжечки (38). */
export const WRITEOFF_CATEGORY_IDS = new Set<string>(["36", "38"]);

/** Destination storage «Списання ХЛІБА» (Poster storage_id 54). Overridable via env. */
export const BREAD_WRITEOFF_STORAGE_ID = Number(process.env.BREAD_WRITEOFF_STORAGE_ID) || 54;
export const BREAD_WRITEOFF_STORAGE_NAME = "Списання ХЛІБА";

/**
 * Bread is written off in pieces only. Poster's product card says unit "kg"
 * (that is the item's weight, `out` grams), but these products are not
 * weighed (`weight_flag` 0) and their storage ingredient is counted in pieces
 * (`ingredient_unit` "p"); real movings to storage 54 carry piece counts.
 * The unit is therefore fixed, never taken from the product card.
 */
export const WRITEOFF_UNIT = "шт";

export interface WriteoffItem {
  product_id: number;
  ingredient_id: number;
  name: string;
  unit: string;
  category_id: string;
  category_name: string;
}
export interface WriteoffCategory {
  category_id: string;
  category_name: string;
  items: WriteoffItem[];
}

type RawProduct = {
  product_id: string | number;
  product_name: string;
  menu_category_id?: string | number;
  ingredient_id?: string | number;
  type?: string | number;
  weight_flag?: string | number;
  unit?: string;
};

/**
 * Chain check «product»: a write-off line must be a Poster товар (type 2) that
 * is sold by the piece (weight_flag 0) and has a storage ingredient. Anything
 * else (dish, semi-finished, weighed item) is never offered or accepted.
 */
export function isPieceProduct(p: RawProduct): boolean {
  const ing = p.ingredient_id != null ? Number(p.ingredient_id) : 0;
  return String(p.type ?? "") === "2" && String(p.weight_flag ?? "0") === "0" && Number.isSafeInteger(ing) && ing > 0;
}

/**
 * Products eligible for bread write-off: menu items in categories 36/38 that
 * are piece товари with a storage ingredient (isPieceProduct), minus the parked
 * ones (writeoffHidden). Grouped by category (хліб first, then пиріжки).
 */
export async function getWriteoffCatalog(token: string): Promise<WriteoffCategory[]> {
  const { products, categories } = await loadPosterCatalog(token);
  const catName = new Map(categories.map((c) => [String(c.category_id), c.category_name]));
  const byCat = new Map<string, WriteoffCategory>();

  for (const p of products as unknown as RawProduct[]) {
    const cid = p.menu_category_id != null ? String(p.menu_category_id) : "";
    if (!WRITEOFF_CATEGORY_IDS.has(cid)) continue;
    // Parked products (shared/lib/writeoffHidden.ts): not offered and, since the
    // server validates against this catalog, not accepted either.
    if (isWriteoffProductHidden(Number(p.product_id))) continue;
    if (!isPieceProduct(p)) continue;
    const ing = Number(p.ingredient_id);

    let cat = byCat.get(cid);
    if (!cat) {
      cat = { category_id: cid, category_name: catName.get(cid) ?? cid, items: [] };
      byCat.set(cid, cat);
    }
    cat.items.push({
      product_id: Number(p.product_id),
      ingredient_id: ing,
      name: p.product_name,
      unit: WRITEOFF_UNIT,
      category_id: cid,
      category_name: cat.category_name,
    });
  }

  const cats = [...byCat.values()].sort((a, b) => Number(a.category_id) - Number(b.category_id));
  for (const c of cats) c.items.sort((a, b) => a.name.localeCompare(b.name, "uk"));
  return cats;
}

/** Flat map product_id → item, for server-side validation of submitted lines. */
export function writeoffCatalogMap(cats: WriteoffCategory[]): Map<number, WriteoffItem> {
  const m = new Map<number, WriteoffItem>();
  for (const c of cats) for (const it of c.items) m.set(it.product_id, it);
  return m;
}

type RawLeftover = { ingredient_id: string | number; storage_ingredient_left: string | number };

/**
 * Current leftovers of one storage as ingredient_id → quantity. Used to show
 * «залишок N шт» and to flag over-stock lines; never blocks an act.
 */
export async function loadLeftoverMap(storageId: number, token: string): Promise<Map<number, number>> {
  const rows = await posterRequest<RawLeftover[]>(
    "storage.getStorageLeftovers",
    { storage_id: String(storageId), zero_leftovers: "true" },
    token,
  );
  const map = new Map<number, number>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const qty = Number(r.storage_ingredient_left);
    map.set(Number(r.ingredient_id), Number.isFinite(qty) ? qty : 0);
  }
  return map;
}
