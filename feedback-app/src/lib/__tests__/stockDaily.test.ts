import { describe, expect, it, vi } from "vitest";
import {
  addDays,
  getLatestStoreSnapshot,
  kyivParts,
  runStockDaily,
  supabaseStockDailyRepo,
  type DailyRow,
  type RunDeps,
  type StockDailyRepo,
  type StockNotification,
} from "@/lib/stockDaily";
import type { StoreStockSnapshot } from "@/lib/stock";

// 2026-12-03 15:00:05 Kyiv (EET, UTC+2)
const AT_1500 = new Date("2026-12-03T13:00:05Z");
const AT_1510 = new Date("2026-12-03T13:10:02Z");

function memRepo(opts: { stores?: number[]; sellers?: string[]; rows?: DailyRow[] } = {}) {
  const rows = new Map<string, DailyRow>();
  for (const r of opts.rows ?? []) rows.set(`${r.store_id}|${r.snapshot_date}`, r);
  const runs = new Map<string, { notified_at: string | null; notified_count: number | null }>();
  const notifications: StockNotification[] = [];
  const deletedBefore: string[] = [];
  const repo: StockDailyRepo = {
    listStoreIds: async () => opts.stores ?? [7, 8, 9],
    getRowsForDate: async (date) =>
      [...rows.values()].filter((r) => r.snapshot_date === date).map((r) => ({ ...r })),
    upsertRows: async (list) => {
      for (const r of list) rows.set(`${r.store_id}|${r.snapshot_date}`, { ...r });
    },
    deleteBefore: async (date) => {
      deletedBefore.push(date);
      for (const [k, r] of rows) if (r.snapshot_date < date) rows.delete(k);
    },
    claimNotify: async (date) => {
      const run = runs.get(date) ?? { notified_at: null, notified_count: null };
      runs.set(date, run);
      if (run.notified_at) return false;
      run.notified_at = "now";
      return true;
    },
    setNotifiedCount: async (date, n) => {
      runs.get(date)!.notified_count = n;
    },
    listNotifiableSellerIds: async () => opts.sellers ?? ["s1", "s2"],
    insertNotifications: async (list) => {
      notifications.push(...list);
    },
  };
  return { repo, rows, runs, notifications, deletedBefore };
}

function snap(storeId: number, status: StoreStockSnapshot["status"] = "ok"): StoreStockSnapshot {
  return {
    store_id: storeId,
    storage_id: status === "storage_unmapped" ? null : storeId * 10,
    taken_at: "2026-12-03T13:00:06.000Z",
    status,
    categories:
      status === "ok"
        ? [{ category_id: "1", category_name: "Хліб", items: [{ product_id: 1, name: "Багет", unit: "шт", quantity: 3 }] }]
        : [],
    total_items: status === "ok" ? 1 : 0,
    total_in_stock: status === "ok" ? 1 : 0,
  };
}

function deps(statusByStore: Record<number, StoreStockSnapshot["status"] | "throw"> = {}, catalogFails = false) {
  const built: number[] = [];
  const d: RunDeps = {
    loadCatalog: vi.fn(async () => {
      if (catalogFails) throw new Error("down");
      return { products: [], categories: [] };
    }),
    build: vi.fn(async (id: number) => {
      built.push(id);
      const s = statusByStore[id] ?? "ok";
      if (s === "throw") throw new Error("boom");
      return snap(id, s);
    }),
  };
  return { d, built };
}

describe("kyiv time helpers", () => {
  it("15:00 Kyiv in winter (UTC+2) and summer (UTC+3)", () => {
    expect(kyivParts(new Date("2026-12-03T13:00:00Z"))).toEqual({ date: "2026-12-03", hour: 15, minute: 0 });
    expect(kyivParts(new Date("2026-07-03T12:00:00Z"))).toEqual({ date: "2026-07-03", hour: 15, minute: 0 });
  });

  it("Kyiv date flips before UTC midnight", () => {
    expect(kyivParts(new Date("2026-12-03T22:30:00Z")).date).toBe("2026-12-04");
  });

  it("addDays crosses months/years", () => {
    expect(addDays("2026-12-03", -6)).toBe("2026-11-27");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
  });
});

describe("runStockDaily", () => {
  it("first run: snapshots every store, stores data, notifies each seller once", async () => {
    const m = memRepo();
    const { d, built } = deps({ 9: "storage_unmapped" });
    const res = await runStockDaily(m.repo, "tok", AT_1500, { final: false }, d);
    expect(built.sort()).toEqual([7, 8, 9]);
    expect(res).toMatchObject({ date: "2026-12-03", stores: 3, attempted: 3, ok: 2, storage_unmapped: 1, failed: 0 });
    expect(res.notify).toBe("sent");
    expect(m.notifications.map((n) => n.recipient_user_id)).toEqual(["s1", "s2"]);
    expect(m.notifications[0]).toMatchObject({ type: "stock.snapshot_ready", title: "Залишки на 15:00 готові" });
    expect(m.notifications[0].body).toContain("03.12.2026");
    const row7 = m.rows.get("7|2026-12-03")!;
    expect(row7).toMatchObject({ status: "ok", storage_id: 70, attempts: 1, last_error: null });
    expect(row7.data.categories[0].items[0].name).toBe("Багет");
    expect(m.rows.get("9|2026-12-03")!.data).toEqual({ categories: [], total_items: 0, total_in_stock: 0 });
    expect(m.runs.get("2026-12-03")!.notified_count).toBe(2);
  });

  it("failed store: no notification before the final run; retry touches only the failed store", async () => {
    const m = memRepo();
    const first = deps({ 8: "poster_unavailable" });
    const r1 = await runStockDaily(m.repo, "tok", AT_1500, { final: false }, first.d);
    expect(r1).toMatchObject({ ok: 2, failed: 1, notify: "waiting_retry", notified: 0 });
    expect(m.rows.get("8|2026-12-03")).toMatchObject({ status: "failed", attempts: 1, last_error: "poster_unavailable" });
    expect(m.notifications).toHaveLength(0);

    const second = deps({ 8: "poster_unavailable" });
    const r2 = await runStockDaily(m.repo, "tok", AT_1510, { final: true }, second.d);
    expect(second.built).toEqual([8]);
    expect(m.rows.get("8|2026-12-03")!.attempts).toBe(2);
    expect(r2).toMatchObject({ attempted: 1, ok: 2, failed: 1, notify: "sent", notified: 2 });
  });

  it("a successful retry replaces the failed row and notifies (nothing failed)", async () => {
    const m = memRepo();
    await runStockDaily(m.repo, "tok", AT_1500, { final: false }, deps({ 8: "throw" }).d);
    expect(m.rows.get("8|2026-12-03")!.status).toBe("failed");
    const retry = deps();
    const r = await runStockDaily(m.repo, "tok", AT_1500, { final: false }, retry.d);
    expect(retry.built).toEqual([8]);
    expect(m.rows.get("8|2026-12-03")).toMatchObject({ status: "ok", attempts: 2, last_error: null });
    expect(r.notify).toBe("sent");
  });

  it("never notifies twice a day", async () => {
    const m = memRepo();
    await runStockDaily(m.repo, "tok", AT_1500, { final: false }, deps().d);
    const again = deps();
    const r = await runStockDaily(m.repo, "tok", AT_1510, { final: true }, again.d);
    expect(again.built).toEqual([]);
    expect(r).toMatchObject({ attempted: 0, notify: "already_sent" });
    expect(m.notifications).toHaveLength(2);
  });

  it("catalog down: every store failed, catalog error recorded; final run sends the «не вдалося» text", async () => {
    const m = memRepo();
    const { d, built } = deps({}, true);
    const r = await runStockDaily(m.repo, "tok", AT_1510, { final: true }, d);
    expect(built).toEqual([]);
    expect(r).toMatchObject({ ok: 0, failed: 3, notify: "sent" });
    expect(m.rows.get("7|2026-12-03")!.last_error).toBe("poster_catalog_unavailable");
    expect(m.notifications[0].title).toBe("Залишки на 15:00 не вдалося отримати");
  });

  it("keeps 7 days: deletes rows older than today-6", async () => {
    const old: DailyRow = {
      store_id: 7,
      snapshot_date: "2026-11-26",
      status: "ok",
      storage_id: 70,
      taken_at: "x",
      data: { categories: [], total_items: 0, total_in_stock: 0 },
      attempts: 1,
      last_error: null,
    };
    const m = memRepo({ rows: [old, { ...old, snapshot_date: "2026-11-27" }] });
    await runStockDaily(m.repo, "tok", AT_1500, { final: false }, deps().d);
    expect(m.deletedBefore).toEqual(["2026-11-27"]);
    expect(m.rows.has("7|2026-11-26")).toBe(false);
    expect(m.rows.has("7|2026-11-27")).toBe(true);
  });

  it("no active stores: nothing to do, no notification", async () => {
    const m = memRepo({ stores: [] });
    const r = await runStockDaily(m.repo, "tok", AT_1500, { final: true }, deps().d);
    expect(r).toMatchObject({ stores: 0, notify: "no_stores" });
    expect(m.notifications).toHaveLength(0);
  });
});

describe("getLatestStoreSnapshot", () => {
  function db(rows: unknown[] | null, error: unknown = null) {
    const chain: Record<string, unknown> = {};
    for (const k of ["select", "eq", "order"]) chain[k] = () => chain;
    chain.limit = async () => ({ data: rows, error });
    return { from: () => chain };
  }
  const data = {
    categories: [{ category_id: "1", category_name: "Хліб", items: [{ product_id: 1, name: "Багет", unit: "шт", quantity: 2 }] }],
    total_items: 1,
    total_in_stock: 1,
  };

  it("returns the newest ok snapshot and the newest row status", async () => {
    const r = await getLatestStoreSnapshot(
      db([
        { snapshot_date: "2026-12-03", status: "failed", storage_id: 70, taken_at: "t3", data: {} },
        { snapshot_date: "2026-12-02", status: "ok", storage_id: 70, taken_at: "t2", data },
      ]),
      7,
    );
    expect(r).toMatchObject({ snapshot_date: "2026-12-02", latest_date: "2026-12-03", latest_status: "failed" });
    expect(r.snapshot).toMatchObject({ store_id: 7, status: "ok", taken_at: "t2", total_items: 1 });
  });

  it("no rows → nulls; malformed data → empty snapshot, not a crash", async () => {
    expect(await getLatestStoreSnapshot(db([]), 7)).toEqual({
      snapshot: null,
      snapshot_date: null,
      latest_date: null,
      latest_status: null,
    });
    const r = await getLatestStoreSnapshot(
      db([{ snapshot_date: "2026-12-03", status: "ok", storage_id: 1, taken_at: "t", data: { categories: "x" } }]),
      7,
    );
    expect(r.snapshot).toMatchObject({ categories: [], total_items: 0 });
  });

  it("table not created yet (migration 062 pending) → «no cuts», not an error", async () => {
    for (const code of ["42P01", "PGRST205"]) {
      expect((await getLatestStoreSnapshot(db(null, { code }), 7)).snapshot).toBeNull();
    }
  });

  it("throws on DB error", async () => {
    await expect(getLatestStoreSnapshot(db(null, { message: "x" }), 7)).rejects.toThrow("db_error");
  });
});

describe("supabaseStockDailyRepo: store excluded from «Залишки» (24)", () => {
  function db(tables: Record<string, unknown[]>) {
    return {
      from(table: string) {
        const res = { data: tables[table] ?? [], error: null };
        const chain: Record<string, unknown> = {};
        for (const k of ["select", "eq", "is"]) chain[k] = () => chain;
        chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(res).then(ok);
        return chain;
      },
    };
  }

  it("leaves it out of the cut", async () => {
    const repo = supabaseStockDailyRepo(
      db({ v_stores: [{ id: 7, is_active: true }, { id: 24, is_active: true }, { id: 9, is_active: false }] }),
    );
    expect(await repo.listStoreIds()).toEqual([7]);
  });

  it("does not notify a seller whose only stores are excluded", async () => {
    const repo = supabaseStockDailyRepo(
      db({
        users: [
          { id: "home24", store_id: 24 },
          { id: "home24+perm7", store_id: 24 },
          { id: "perm24only", store_id: null },
          { id: "home7", store_id: 7 },
        ],
        seller_store_permissions: [
          { seller_id: "home24+perm7", store_id: 7 },
          { seller_id: "perm24only", store_id: 24 },
        ],
      }),
    );
    expect(await repo.listNotifiableSellerIds()).toEqual(["home24+perm7", "home7"]);
  });
});
