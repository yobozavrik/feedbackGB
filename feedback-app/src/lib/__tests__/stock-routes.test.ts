import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreStockSnapshot } from "@/lib/stock";

type Res = { data: unknown; error: unknown };
const state = vi.hoisted(() => ({
  session: { uid: "u1", role: "seller" } as { uid: string; role: string } | null,
  actor: { role: "seller", is_active: true } as Record<string, unknown> | null,
  sellerStores: [{ id: 7, name: "Центр", kind: "home" }] as { id: number; name: string; kind: string }[] | null,
  storesView: { data: [{ id: 8, name: "Арсенал" }, { id: 7, name: "Центр" }], error: null } as Res,
  token: "tok" as string | null,
  snapshotStatus: "ok" as string,
  snapshotCalls: [] as number[],
  dailyRows: [] as unknown[],
}));

vi.mock("next/headers", () => ({ cookies: () => ({ get: () => ({ value: "tok" }) }) }));
vi.mock("@/lib/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/session")>()),
  verifySession: vi.fn(async () => state.session),
}));
vi.mock("@/lib/supabase", () => ({
  getServerSupabase: () => ({
    from(table: string) {
      const res: Res =
        table === "users"
          ? { data: state.actor, error: null }
          : table === "v_stores"
            ? state.storesView
            : table === "stock_daily_snapshots"
              ? { data: state.dailyRows, error: null }
              : { data: null, error: null };
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: async () => res,
        maybeSingle: async () =>
          table === "v_stores" ? { data: { name: "Арсенал" }, error: null } : res,
        then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(res).then(ok, ko),
      };
      return chain;
    },
  }),
}));
vi.mock("@/lib/poster", () => ({ getPosterToken: () => state.token }));
vi.mock("@/lib/stock", async (orig) => ({
  ...(await orig<typeof import("@/lib/stock")>()),
  getSellerStores: vi.fn(async () => state.sellerStores),
  buildStoreStockSnapshot: vi.fn(async (storeId: number): Promise<StoreStockSnapshot> => {
    state.snapshotCalls.push(storeId);
    return {
      store_id: storeId,
      storage_id: 12,
      taken_at: "2026-12-03T10:00:00Z",
      status: state.snapshotStatus as StoreStockSnapshot["status"],
      categories:
        state.snapshotStatus === "ok"
          ? [{ category_id: "10", category_name: "Хліб", items: [{ product_id: 1, name: "Багет", unit: "шт", quantity: 5 }] }]
          : [],
      total_items: state.snapshotStatus === "ok" ? 1 : 0,
      total_in_stock: state.snapshotStatus === "ok" ? 1 : 0,
    };
  }),
}));

import { GET as snapshotGET } from "@/app/api/stock/snapshot/route";
import { GET as reportGET } from "@/app/api/stock/report/route";
import { GET as storesGET } from "@/app/api/stock/stores/route";
import { GET as dailyGET } from "@/app/api/stock/daily/route";
import { GET as dailyReportGET } from "@/app/api/stock/daily/report/route";

const url = (path: string, store?: string) =>
  new Request(`http://local/api/stock/${path}${store !== undefined ? `?store_id=${store}` : ""}`);

beforeEach(() => {
  state.session = { uid: "u1", role: "seller" };
  state.actor = { role: "seller", is_active: true };
  state.sellerStores = [{ id: 7, name: "Центр", kind: "home" }];
  state.storesView = { data: [{ id: 8, name: "Арсенал" }, { id: 7, name: "Центр" }], error: null };
  state.token = "tok";
  state.snapshotStatus = "ok";
  state.snapshotCalls = [];
  state.dailyRows = [];
  process.env.STOCK_LIVE_ENABLED = "1";
});

describe.each([
  ["snapshot", snapshotGET],
  ["report", reportGET],
] as const)("/api/stock/%s access", (name, GET) => {
  it("401 without a session", async () => {
    state.session = null;
    expect((await GET(url(name, "7"))).status).toBe(401);
  });

  it.each(["", "0", "-1", "abc", "7.5"])("400 for store_id=%s", async (v) => {
    expect((await GET(url(name, v))).status).toBe(400);
  });

  it("403 for a seller on someone else's store, Poster is not called", async () => {
    expect((await GET(url(name, "8"))).status).toBe(403);
    expect(state.snapshotCalls).toEqual([]);
  });

  it("403 for a deactivated user even with a valid session", async () => {
    state.actor = { role: "admin", is_active: false };
    expect((await GET(url(name, "7"))).status).toBe(403);
  });

  it("403 when the session says admin but the DB says seller (stale role)", async () => {
    state.session = { uid: "u1", role: "admin" };
    expect((await GET(url(name, "8"))).status).toBe(403);
  });

  it("403 when the seller store lookup fails", async () => {
    state.sellerStores = null;
    expect((await GET(url(name, "7"))).status).toBe(403);
  });

  it("admin may read any store", async () => {
    state.actor = { role: "admin", is_active: true };
    expect((await GET(url(name, "8"))).status).toBe(200);
    expect(state.snapshotCalls).toEqual([8]);
  });

  it("503 when Poster is not configured", async () => {
    state.token = null;
    expect((await GET(url(name, "7"))).status).toBe(503);
  });

  it("502 when Poster is unavailable", async () => {
    state.snapshotStatus = "poster_unavailable";
    const res = await GET(url(name, "7"));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "poster_unavailable" });
  });
});

describe.each([
  ["snapshot", snapshotGET],
  ["report", reportGET],
] as const)("live /api/stock/%s is a stub by default", (name, GET) => {
  it("404 live_disabled without STOCK_LIVE_ENABLED, Poster not called", async () => {
    delete process.env.STOCK_LIVE_ENABLED;
    const res = await GET(url(name, "7"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "live_disabled" });
    expect(state.snapshotCalls).toEqual([]);
  });

  it("still 401 without a session", async () => {
    delete process.env.STOCK_LIVE_ENABLED;
    state.session = null;
    expect((await GET(url(name, "7"))).status).toBe(401);
  });
});

const DAILY_OK = {
  snapshot_date: "2026-12-03",
  status: "ok",
  storage_id: 12,
  taken_at: "2026-12-03T13:00:06Z",
  data: {
    categories: [{ category_id: "10", category_name: "Хліб", items: [{ product_id: 1, name: "Багет", unit: "шт", quantity: 5 }] }],
    total_items: 1,
    total_in_stock: 1,
  },
};

describe.each([
  ["daily", dailyGET],
  ["daily/report", dailyReportGET],
] as const)("/api/stock/%s access (15:00 cut)", (name, GET) => {
  beforeEach(() => {
    state.dailyRows = [DAILY_OK];
  });

  it("401 without a session", async () => {
    state.session = null;
    expect((await GET(url(name, "7"))).status).toBe(401);
  });

  it.each(["", "0", "abc"])("400 for store_id=%s", async (v) => {
    expect((await GET(url(name, v))).status).toBe(400);
  });

  it("403 for a seller on someone else's store", async () => {
    expect((await GET(url(name, "8"))).status).toBe(403);
  });

  it("403 for a deactivated user / stale admin role", async () => {
    state.actor = { role: "admin", is_active: false };
    expect((await GET(url(name, "7"))).status).toBe(403);
    state.actor = { role: "seller", is_active: true };
    state.session = { uid: "u1", role: "admin" };
    expect((await GET(url(name, "8"))).status).toBe(403);
  });

  it("works with live stock disabled and never calls Poster", async () => {
    delete process.env.STOCK_LIVE_ENABLED;
    expect((await GET(url(name, "7"))).status).toBe(200);
    state.actor = { role: "admin", is_active: true };
    expect((await GET(url(name, "8"))).status).toBe(200);
    expect(state.snapshotCalls).toEqual([]);
  });
});

describe("/api/stock/daily payload", () => {
  it("latest ok cut + newest row status + Kyiv today", async () => {
    state.dailyRows = [{ ...DAILY_OK, snapshot_date: "2026-12-04", status: "failed", data: {} }, DAILY_OK];
    const body = await (await dailyGET(url("daily", "7"))).json();
    expect(body).toMatchObject({ snapshot_date: "2026-12-03", latest_date: "2026-12-04", latest_status: "failed" });
    expect(body.snapshot.categories[0].items[0].name).toBe("Багет");
    expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof body.kyiv_hour).toBe("number");
  });

  it("no cuts yet → snapshot null (200)", async () => {
    const res = await dailyGET(url("daily", "7"));
    expect(res.status).toBe(200);
    expect((await res.json()).snapshot).toBeNull();
  });
});

describe("/api/stock/daily/report PDF", () => {
  it("PDF of the stored cut, file named by store and date", async () => {
    state.dailyRows = [DAILY_OK];
    const res = await dailyReportGET(url("daily/report", "7"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="zalyshky-7-2026-12-03-1500.pdf"');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  });

  it("404 no_snapshot when there is no ok cut", async () => {
    state.dailyRows = [{ ...DAILY_OK, status: "failed", data: {} }];
    const res = await dailyReportGET(url("daily/report", "7"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no_snapshot" });
  });
});

describe("/api/stock/snapshot payload", () => {
  it("returns the snapshot for the seller's own store", async () => {
    const res = await snapshotGET(url("snapshot", "7"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.snapshot).toMatchObject({ store_id: 7, status: "ok", total_items: 1 });
  });

  it("storage_unmapped is a 200 with the status (UI shows a hint)", async () => {
    state.snapshotStatus = "storage_unmapped";
    const res = await snapshotGET(url("snapshot", "7"));
    expect(res.status).toBe(200);
    expect((await res.json()).snapshot.status).toBe("storage_unmapped");
  });
});

describe("/api/stock/report PDF", () => {
  it("returns a non-cached PDF attachment with an ASCII filename", async () => {
    const res = await reportGET(url("report", "7"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="zalyshky-7-\d{4}-\d{2}-\d{2}\.pdf"$/);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Buffer.from(bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
  });
});

describe("/api/stock/stores", () => {
  it("401 without a session", async () => {
    state.session = null;
    expect((await storesGET()).status).toBe(401);
  });

  it("403 for an inactive user", async () => {
    state.actor = { role: "seller", is_active: false };
    expect((await storesGET()).status).toBe(403);
  });

  it("seller gets only their stores", async () => {
    const body = await (await storesGET()).json();
    expect(body.stores).toEqual([{ id: 7, name: "Центр", kind: "home" }]);
  });

  it("admin gets every store sorted by name", async () => {
    state.actor = { role: "super_admin", is_active: true };
    const body = await (await storesGET()).json();
    expect(body.stores.map((s: { name: string }) => s.name)).toEqual(["Арсенал", "Центр"]);
  });

  it("500 when the admin store list fails", async () => {
    state.actor = { role: "admin", is_active: true };
    state.storesView = { data: null, error: { message: "x" } };
    expect((await storesGET()).status).toBe(500);
  });
});

describe("store excluded from «Залишки» (Берегомет, 24)", () => {
  it.each([
    ["snapshot", snapshotGET],
    ["report", reportGET],
    ["daily", dailyGET],
    ["daily/report", dailyReportGET],
  ] as const)("/api/stock/%s answers 404 store_excluded, even for its own seller", async (name, GET) => {
    state.sellerStores = [{ id: 24, name: "Берегомет", kind: "home" }];
    const res = await GET(url(name, "24"));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("store_excluded");
    expect(state.snapshotCalls).toEqual([]);
  });

  it("is dropped from a seller's list and counted as excluded", async () => {
    state.sellerStores = [
      { id: 24, name: "Берегомет", kind: "home" },
      { id: 7, name: "Центр", kind: "replacement" },
    ];
    const body = await (await storesGET()).json();
    expect(body.stores).toEqual([{ id: 7, name: "Центр", kind: "replacement" }]);
    expect(body.excluded).toBe(1);
  });

  it("is dropped from the admin list", async () => {
    state.actor = { role: "admin", is_active: true };
    state.storesView = { data: [{ id: 24, name: "Берегомет" }, { id: 7, name: "Центр" }], error: null };
    const body = await (await storesGET()).json();
    expect(body.stores.map((s: { id: number }) => s.id)).toEqual([7]);
  });
});
