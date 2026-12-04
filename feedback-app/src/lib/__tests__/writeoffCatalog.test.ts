import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/stock", () => ({
  loadPosterCatalog: vi.fn(async () => ({
    categories: [
      { category_id: 36, category_name: "Крафтовий хліб" },
      { category_id: 38, category_name: "ПИРІЖЕЧКИ" },
      { category_id: 10, category_name: "Млинці" },
    ],
    products: [
      { product_id: 833, product_name: "Багет", menu_category_id: 36, ingredient_id: 900, type: "2", weight_flag: "0", unit: "kg" },
      { product_id: 766, product_name: 'Хліб "Діжонський"', menu_category_id: 36, ingredient_id: 901, type: "2", weight_flag: "0", unit: "kg" },
      { product_id: 761, product_name: 'Хліб "Кукурудзяний"', menu_category_id: 36, ingredient_id: 902, type: "2", weight_flag: "0", unit: "kg" },
      { product_id: 1037, product_name: "Кекс шоколадний з вишнею шт", menu_category_id: 38, ingredient_id: 903, type: "2", weight_flag: "0", unit: "kg" },
      { product_id: 1168, product_name: "Паска 300г", menu_category_id: 38, ingredient_id: 904, type: "2", weight_flag: "0", unit: "kg" },
      { product_id: 500, product_name: "Пиріжок з капустою", menu_category_id: 38, ingredient_id: 905, type: "2", weight_flag: "0", unit: "kg" },
      { product_id: 585, product_name: "Млинці кукурудзяні", menu_category_id: 10, ingredient_id: 906, type: "2", weight_flag: "0", unit: "kg" },
      // chain check «product»: weighed item, dish (type 1), semi-finished (3), no ingredient
      { product_id: 701, product_name: "Хліб ваговий", menu_category_id: 36, ingredient_id: 907, type: "2", weight_flag: "1", unit: "kg" },
      { product_id: 702, product_name: "Тех-карта", menu_category_id: 36, ingredient_id: 908, type: "1", weight_flag: "0", unit: "kg" },
      { product_id: 703, product_name: "Напівфабрикат", menu_category_id: 38, ingredient_id: 909, type: "3", weight_flag: "0", unit: "kg" },
      { product_id: 704, product_name: "Без інгредієнта", menu_category_id: 38, type: "2", weight_flag: "0", unit: "kg" },
    ],
  })),
}));
vi.mock("@/lib/poster", () => ({ posterRequest: vi.fn() }));

import { WRITEOFF_UNIT, getWriteoffCatalog, writeoffCatalogMap } from "@/lib/writeoff";
import { computeLines } from "@/lib/writeoffService";
import { WRITEOFF_HIDDEN_PRODUCT_IDS } from "@/lib/writeoffHidden";

describe("bread write-off catalog — parked products", () => {
  it("lists exactly the 4 parked ids", () => {
    expect([...WRITEOFF_HIDDEN_PRODUCT_IDS].sort((a, b) => a - b)).toEqual([761, 766, 1037, 1168]);
  });

  it("parked products are not offered; the rest of 36/38 stays", async () => {
    const cats = await getWriteoffCatalog("tok");
    expect(cats.map((c) => [c.category_id, c.items.map((i) => i.product_id)])).toEqual([
      ["36", [833]],
      ["38", [500]],
    ]);
  });

  it("server refuses a parked product even if a client sends it", async () => {
    const map = writeoffCatalogMap(await getWriteoffCatalog("tok"));
    expect(computeLines([{ product_id: 1168, num: 1 }], map, null)).toEqual({ error: "product_not_allowed" });
    expect(computeLines([{ product_id: 833, num: 2 }], map, null)).not.toHaveProperty("error");
  });
});

describe("bread write-off catalog — pieces only (chain check «product»)", () => {
  it("offers only piece товари (type 2, weight_flag 0, with ingredient)", async () => {
    const ids = (await getWriteoffCatalog("tok")).flatMap((c) => c.items.map((i) => i.product_id));
    for (const bad of [701, 702, 703, 704]) expect(ids).not.toContain(bad);
  });

  it("unit is always шт, although Poster's product card says kg", async () => {
    const items = (await getWriteoffCatalog("tok")).flatMap((c) => c.items);
    expect(WRITEOFF_UNIT).toBe("шт");
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) expect(it.unit).toBe("шт");
    const map = writeoffCatalogMap(await getWriteoffCatalog("tok"));
    const res = computeLines([{ product_id: 833, num: 2 }], map, null);
    expect("lines" in res && res.lines[0].unit).toBe("шт");
  });

  it("server refuses a weighed product even if a client sends it", async () => {
    const map = writeoffCatalogMap(await getWriteoffCatalog("tok"));
    expect(computeLines([{ product_id: 701, num: 1 }], map, null)).toEqual({ error: "product_not_allowed" });
  });
});
