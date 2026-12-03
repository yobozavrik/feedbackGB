import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/stock", () => ({
  loadPosterCatalog: vi.fn(async () => ({
    categories: [
      { category_id: 36, category_name: "Крафтовий хліб" },
      { category_id: 38, category_name: "ПИРІЖЕЧКИ" },
      { category_id: 10, category_name: "Млинці" },
    ],
    products: [
      { product_id: 833, product_name: "Багет", menu_category_id: 36, ingredient_id: 900, unit: "p" },
      { product_id: 766, product_name: 'Хліб "Діжонський"', menu_category_id: 36, ingredient_id: 901 },
      { product_id: 761, product_name: 'Хліб "Кукурудзяний"', menu_category_id: 36, ingredient_id: 902 },
      { product_id: 1037, product_name: "Кекс шоколадний з вишнею шт", menu_category_id: 38, ingredient_id: 903 },
      { product_id: 1168, product_name: "Паска 300г", menu_category_id: 38, ingredient_id: 904 },
      { product_id: 500, product_name: "Пиріжок з капустою", menu_category_id: 38, ingredient_id: 905 },
      { product_id: 585, product_name: "Млинці кукурудзяні", menu_category_id: 10, ingredient_id: 906 },
    ],
  })),
}));
vi.mock("@/lib/poster", () => ({ posterRequest: vi.fn() }));

import { getWriteoffCatalog, writeoffCatalogMap } from "@/lib/writeoff";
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
