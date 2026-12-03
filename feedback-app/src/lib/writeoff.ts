import { loadPosterCatalog } from "./stock";
import { posterRequest } from "./poster";
import { formatProductUnitUk } from "./productUnits";
import { isWriteoffProductHidden } from "./writeoffHidden";

/** Categories offered for bread write-off: Крафтовий хліб (36), Пиріжечки (38). */
export const WRITEOFF_CATEGORY_IDS = new Set<string>(["36", "38"]);

/** Destination storage «Списання ХЛІБА» (Poster storage_id 54). Overridable via env. */
export const BREAD_WRITEOFF_STORAGE_ID = Number(process.env.BREAD_WRITEOFF_STORAGE_ID) || 54;
export const BREAD_WRITEOFF_STORAGE_NAME = "Списання ХЛІБА";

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
  unit?: string;
};

function toUnit(code: string | undefined): string {
  const u = formatProductUnitUk(code);
  return u && u !== "Невідома одиниця" ? u : "шт";
}

/**
 * Products eligible for bread write-off: menu items in categories 36/38 that
 * carry a storage ingredient_id, minus the parked ones (writeoffHidden). Grouped by category (хліб first, then пиріжки).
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
    const ing = p.ingredient_id != null ? Number(p.ingredient_id) : 0;
    if (!ing) continue;

    let cat = byCat.get(cid);
    if (!cat) {
      cat = { category_id: cid, category_name: catName.get(cid) ?? cid, items: [] };
      byCat.set(cid, cat);
    }
    cat.items.push({
      product_id: Number(p.product_id),
      ingredient_id: ing,
      name: p.product_name,
      unit: toUnit(p.unit),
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
