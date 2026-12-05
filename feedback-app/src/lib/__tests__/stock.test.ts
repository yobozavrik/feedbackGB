import { inflateSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const poster = vi.hoisted(() => ({
  responses: {} as Record<string, unknown>,
  calls: [] as string[],
}));

vi.mock("@/lib/poster", () => ({
  posterRequest: vi.fn(async (method: string) => {
    poster.calls.push(method);
    const r = poster.responses[method];
    if (r instanceof Error) throw r;
    return r;
  }),
}));

import { buildStoreStockSnapshot, getSellerStores, loadPosterCatalog } from "@/lib/stock";
import { buildStockPdf } from "@/lib/stockPdf";
import { DEJAVU_BOLD_B64, DEJAVU_REGULAR_B64 } from "@/lib/fonts/dejavu";

const CATALOG = {
  products: [
    { product_id: 1, product_name: "Багет", menu_category_id: 10, ingredient_id: 101 },
    { product_id: 2, product_name: "Абрикосовий", menu_category_id: 10, ingredient_id: 102 },
    { product_id: 3, product_name: "Капучино", menu_category_id: 20, ingredient_id: 0 }, // no storage link
    { product_id: 4, product_name: "Верховода-товар", menu_category_id: 33, ingredient_id: 104 }, // excluded
    { product_id: 5, product_name: "Прихований", menu_category_id: 40, ingredient_id: 105 }, // hidden category
    { product_id: 6, product_name: "Безкатегорійний", ingredient_id: 106 },
    { product_id: 7, product_name: "Ваговий", menu_category_id: 30, ingredient_id: 107 },
  ],
  categories: [
    { category_id: 10, category_name: "Хліб" },
    { category_id: 20, category_name: "Кава" },
    { category_id: 30, category_name: "Випічка" },
    { category_id: 33, category_name: "Верховода" },
    { category_id: 40, category_name: "Архів", category_hidden: "1" },
  ],
};

const LEFTOVERS = [
  { ingredient_id: "101", storage_ingredient_left: "5", ingredient_unit: "p" },
  { ingredient_id: "102", storage_ingredient_left: "0", ingredient_unit: "p" },
  { ingredient_id: "104", storage_ingredient_left: "9", ingredient_unit: "p" },
  { ingredient_id: "105", storage_ingredient_left: "9", ingredient_unit: "p" },
  { ingredient_id: "107", storage_ingredient_left: "1.25", ingredient_unit: "kg" },
];

beforeEach(() => {
  poster.calls = [];
  poster.responses = {
    "access.getSpots": [{ spot_id: "7", storages: [{ storage_id: "12" }] }],
    "storage.getStorageLeftovers": LEFTOVERS,
    "menu.getProducts": CATALOG.products,
    "menu.getCategories": CATALOG.categories,
  };
});

describe("buildStoreStockSnapshot", () => {
  it("groups finished products by category, skips excluded/hidden/unlinked, sorts uk", async () => {
    const s = await buildStoreStockSnapshot(7, "tok", CATALOG);
    expect(s.status).toBe("ok");
    expect(s.storage_id).toBe(12);
    expect(s.categories.map((c) => c.category_name)).toEqual(["Без категорії", "Випічка", "Хліб"]);
    const bread = s.categories.find((c) => c.category_name === "Хліб")!;
    expect(bread.items.map((i) => [i.name, i.quantity])).toEqual([
      ["Абрикосовий", 0],
      ["Багет", 5],
    ]);
    const weighed = s.categories.find((c) => c.category_name === "Випічка")!.items[0];
    expect(weighed.quantity).toBe(1.25);
    // Product with no leftover row: quantity 0, unit unknown.
    expect(s.categories[0].items[0]).toMatchObject({ name: "Безкатегорійний", quantity: 0, unit: null });
    expect(s.total_items).toBe(4);
    expect(s.total_in_stock).toBe(2);
    const names = s.categories.flatMap((c) => c.items.map((i) => i.name));
    expect(names).not.toContain("Капучино");
    expect(names).not.toContain("Верховода-товар");
    expect(names).not.toContain("Прихований");
  });

  it("storage_unmapped when the spot is unknown or has several storages", async () => {
    poster.responses["access.getSpots"] = [{ spot_id: 7, storages: [{ storage_id: 1 }, { storage_id: 2 }] }];
    expect((await buildStoreStockSnapshot(7, "tok", CATALOG)).status).toBe("storage_unmapped");
    expect((await buildStoreStockSnapshot(99, "tok", CATALOG)).status).toBe("storage_unmapped");
    expect(poster.calls).not.toContain("storage.getStorageLeftovers");
  });

  it("poster_unavailable when getSpots throws", async () => {
    poster.responses["access.getSpots"] = new Error("down");
    const s = await buildStoreStockSnapshot(7, "tok", CATALOG);
    expect(s).toMatchObject({ status: "poster_unavailable", storage_id: null, total_items: 0 });
  });

  it("poster_unavailable when leftovers are not an array (never shows a fake all-zero stock)", async () => {
    poster.responses["storage.getStorageLeftovers"] = { error: "weird" };
    const s = await buildStoreStockSnapshot(7, "tok", CATALOG);
    expect(s).toMatchObject({ status: "poster_unavailable", storage_id: 12, categories: [] });
  });

  it("poster_unavailable when leftovers request throws", async () => {
    poster.responses["storage.getStorageLeftovers"] = new Error("timeout");
    expect((await buildStoreStockSnapshot(7, "tok", CATALOG)).status).toBe("poster_unavailable");
  });
});

describe("loadPosterCatalog", () => {
  it("rejects an empty or malformed menu and does not cache it", async () => {
    poster.responses["menu.getProducts"] = [];
    await expect(loadPosterCatalog("tok", false)).rejects.toThrow("poster_invalid_catalog");
    poster.responses["menu.getProducts"] = CATALOG.products;
    poster.responses["menu.getCategories"] = null;
    await expect(loadPosterCatalog("tok", false)).rejects.toThrow("poster_invalid_catalog");
  });

  it("a broken catalog makes the snapshot poster_unavailable", async () => {
    poster.responses["menu.getProducts"] = "garbage";
    const s = await buildStoreStockSnapshot(7, "tok");
    expect(s.status).toBe("poster_unavailable");
  });

  it("caches a good catalog", async () => {
    await loadPosterCatalog("tok", false);
    poster.calls = [];
    const c = await loadPosterCatalog("tok");
    expect(c.products).toHaveLength(CATALOG.products.length);
    expect(poster.calls).toEqual([]);
  });
});

function fakeDb(tables: Record<string, { data: unknown; error: unknown }>) {
  return {
    from(table: string) {
      const res = tables[table] ?? { data: null, error: null };
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        is: () => chain,
        maybeSingle: async () => res,
        then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(res).then(ok, ko),
      };
      return chain;
    },
  };
}

describe("getSellerStores", () => {
  const stores = { data: [{ id: 7, name: "Центр" }, { id: 8, name: "Арсенал" }, { id: 9, name: "Яр" }], error: null };

  it("home + active replacements, sorted, without duplicates or unknown stores", async () => {
    const db = fakeDb({
      users: { data: { id: "u", store_id: 7, role: "seller", is_active: true }, error: null },
      seller_store_permissions: { data: [{ store_id: 8 }, { store_id: 7 }, { store_id: 555 }], error: null },
      v_stores: stores,
    });
    expect(await getSellerStores(db, "u")).toEqual([
      { id: 8, name: "Арсенал", kind: "replacement" },
      { id: 7, name: "Центр", kind: "home" },
    ]);
  });

  it("null for an inactive user or a DB error", async () => {
    const inactive = fakeDb({
      users: { data: { id: "u", store_id: 7, is_active: false }, error: null },
      seller_store_permissions: { data: [], error: null },
      v_stores: stores,
    });
    expect(await getSellerStores(inactive, "u")).toBeNull();
    const broken = fakeDb({
      users: { data: { id: "u", store_id: 7, is_active: true }, error: null },
      seller_store_permissions: { data: null, error: { message: "x" } },
      v_stores: stores,
    });
    expect(await getSellerStores(broken, "u")).toBeNull();
  });

  it("empty list for a seller without a home store or permissions", async () => {
    const db = fakeDb({
      users: { data: { id: "u", store_id: null, is_active: true }, error: null },
      seller_store_permissions: { data: [], error: null },
      v_stores: stores,
    });
    expect(await getSellerStores(db, "u")).toEqual([]);
  });
});

describe("buildStockPdf", () => {
  it("renders a Cyrillic PDF (smoke)", async () => {
    const snap = await buildStoreStockSnapshot(7, "tok", CATALOG);
    const pdf = await buildStockPdf(
      snap,
      { storeName: "Центр «Хліб»" },
      new Uint8Array(Buffer.from(DEJAVU_REGULAR_B64, "base64")),
      new Uint8Array(Buffer.from(DEJAVU_BOLD_B64, "base64")),
    );
    expect(Buffer.from(pdf.slice(0, 5)).toString("latin1")).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1000);
  });

  it("renders an empty snapshot without throwing", async () => {
    const pdf = await buildStockPdf(
      { store_id: 7, storage_id: 12, taken_at: new Date().toISOString(), status: "ok", categories: [], total_items: 0, total_in_stock: 0 },
      { storeName: "Порожній" },
      new Uint8Array(Buffer.from(DEJAVU_REGULAR_B64, "base64")),
      new Uint8Array(Buffer.from(DEJAVU_BOLD_B64, "base64")),
    );
    expect(Buffer.from(pdf.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  });

  it("paints negative leftovers in the calm danger red, and only them", async () => {
    const snap = (quantity: number) => ({
      store_id: 7,
      storage_id: 12,
      taken_at: new Date().toISOString(),
      status: "ok" as const,
      categories: [
        {
          category_id: "5",
          category_name: "Вареники",
          items: [
            { product_id: 1, name: "Вареники з вишнею", unit: "кг", quantity: 2.5 },
            { product_id: 2, name: "Вареники з сиром", unit: "кг", quantity },
          ],
        },
      ],
      total_items: 2,
      total_in_stock: quantity > 0 ? 2 : 1,
    });
    // Page content streams are Flate-compressed: inflate every stream and join.
    const render = async (q: number) => {
      const pdf = Buffer.from(
        await buildStockPdf(
          snap(q),
          { storeName: "Кварц" },
          new Uint8Array(Buffer.from(DEJAVU_REGULAR_B64, "base64")),
          new Uint8Array(Buffer.from(DEJAVU_BOLD_B64, "base64")),
        ),
      );
      const text = pdf.toString("latin1");
      const out: string[] = [];
      for (const m of text.matchAll(/stream\r?\n/g)) {
        const start = (m.index ?? 0) + m[0].length;
        const end = text.indexOf("endstream", start);
        try {
          out.push(inflateSync(pdf.subarray(start, end)).toString("latin1"));
        } catch {
          // not a Flate stream (or trailing bytes) — skip
        }
      }
      return out.join("\n");
    };
    // NEG_INK = rgb(0.729, 0.102, 0.102) as a fill-colour operator in the page stream.
    expect(await render(-2.961)).toContain("0.729 0.102 0.102 rg");
    expect(await render(0)).not.toContain("0.729 0.102 0.102 rg");
  });
});
