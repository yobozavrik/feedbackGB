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
            : { data: null, error: null };
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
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
