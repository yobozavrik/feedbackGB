import { describe, expect, it } from "vitest";
import { nextDay, parseRange, summarizeBreadActs, type BreadActRow } from "../breadWriteoffs";

function row(over: Partial<BreadActRow>): BreadActRow {
  return {
    id: "a",
    act_code: "SP-1",
    store_id: 1,
    store_name: "S1",
    author_name: null,
    source: "home_store",
    status: "posted",
    dry_run: false,
    poster_moving_id: 10,
    lines: [{ product_id: 1, name: "Багет", num: 3, left_before: 5, over_stock: false }],
    total_qty: 3,
    over_stock_count: 0,
    photo_url: null,
    photo_deleted: false,
    tg_notified: true,
    last_error: null,
    created_at: "2026-12-03T08:00:00Z",
    ...over,
  };
}

describe("summarizeBreadActs", () => {
  it("counts only real posted acts into «Списано» and products", () => {
    const s = summarizeBreadActs([
      row({ id: "1" }),
      row({ id: "2", dry_run: true, store_id: 2 }),
      row({ id: "3", status: "failed", poster_moving_id: null }),
      row({ id: "4", status: "uncertain", over_stock_count: 1 }),
      row({ id: "5", status: "posting" }),
    ]);
    expect(s.acts).toBe(5);
    expect(s.posted_qty).toBe(3);
    expect(s.stores).toBe(2);
    expect(s.not_posted).toBe(2);
    expect(s.dry_run_acts).toBe(1);
    expect(s.over_stock_acts).toBe(1);
    expect(s.products).toEqual([{ name: "Багет", qty: 3 }]);
  });

  it("sorts products by qty desc, then name", () => {
    const s = summarizeBreadActs([
      row({
        lines: [
          { product_id: 1, name: "Багет", num: 2, left_before: null, over_stock: false },
          { product_id: 2, name: "Абрикосовий", num: 2, left_before: null, over_stock: false },
          { product_id: 3, name: "Житній", num: 5, left_before: null, over_stock: false },
        ],
        total_qty: 9,
      }),
    ]);
    expect(s.products.map((p) => p.name)).toEqual(["Житній", "Абрикосовий", "Багет"]);
  });

  it("cancelled acts are excluded from every KPI but counted separately", () => {
    const s = summarizeBreadActs([
      row({ id: "1" }),
      row({ id: "2", status: "cancelled", store_id: 9, over_stock_count: 2, poster_moving_id: null }),
    ]);
    expect(s).toMatchObject({ acts: 1, posted_qty: 3, stores: 1, over_stock_acts: 0, not_posted: 0, cancelled_acts: 1 });
  });

  it("parked products (writeoffHidden) are left out of the per-product summary", () => {
    const s = summarizeBreadActs([
      row({
        lines: [
          { product_id: 1, name: "Багет", num: 3, left_before: null, over_stock: false },
          { product_id: 1168, name: "Паска 300г", num: 2, left_before: null, over_stock: false },
        ],
        total_qty: 5,
      }),
    ]);
    expect(s.products).toEqual([{ name: "Багет", qty: 3 }]);
  });

  it("handles an empty period", () => {
    expect(summarizeBreadActs([])).toMatchObject({ acts: 0, posted_qty: 0, stores: 0, products: [] });
  });
});

describe("parseRange / nextDay", () => {
  it("accepts a valid range up to 93 days", () => {
    expect(parseRange("2026-12-01", "2026-12-03")).toEqual({ from: "2026-12-01", to: "2026-12-03" });
    expect(parseRange("2026-09-01", "2026-12-03")).not.toBeNull();
  });

  it("rejects bad input", () => {
    expect(parseRange(null, "2026-12-03")).toBeNull();
    expect(parseRange("2026-12-04", "2026-12-03")).toBeNull();
    expect(parseRange("03.12.2026", "2026-12-03")).toBeNull();
    expect(parseRange("2026-01-01", "2026-12-03")).toBeNull();
  });

  it("nextDay crosses month and year", () => {
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(nextDay("2026-02-28")).toBe("2026-03-01");
  });
});
