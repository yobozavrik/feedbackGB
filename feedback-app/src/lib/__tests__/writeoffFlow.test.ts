import { beforeEach, describe, expect, it, vi } from "vitest";

// ---- mocks: everything that would touch Poster, DB or Telegram ----
const calls: string[] = [];
const runtime = vi.hoisted(() => ({
  findActBy: vi.fn(),
  insertAct: vi.fn(),
  claimAct: vi.fn(),
  updateAct: vi.fn(),
  uploadActPhoto: vi.fn(),
  buildWriteoffDeps: vi.fn(),
  cancelActRow: vi.fn(),
  openActsOfStore: vi.fn(),
}));
vi.mock("@/lib/writeoffRuntime", () => runtime);
vi.mock("@/lib/writeoff", () => ({
  BREAD_WRITEOFF_STORAGE_ID: 54,
  BREAD_WRITEOFF_STORAGE_NAME: "Списання ХЛІБА",
  getWriteoffCatalog: vi.fn(async () => [
    { category_id: "36", category_name: "Крафтовий хліб", items: [
      { product_id: 833, ingredient_id: 1884, name: "Багет", unit: "шт", category_id: "36", category_name: "Крафтовий хліб" },
    ] },
  ]),
  writeoffCatalogMap: (cats: Array<{ items: Array<{ product_id: number }> }>) =>
    new Map(cats.flatMap((c) => c.items.map((i) => [i.product_id, i]))),
  loadLeftoverMap: vi.fn(async () => new Map([[1884, 6]])),
}));
vi.mock("@/lib/stock", () => ({ getSellerStores: vi.fn() }));

// Chain checks run for real; only the two Poster reads are faked.
// Default world: spot 7 «Центральний» → storage 34 «Магазин "Центральний"»,
// storage 54 «Списання ХЛІБА», ingredient 1884 on storage 34 in pieces.
const chain = vi.hoisted(() => ({
  data: null as unknown as { spots: unknown[]; storages: unknown[] },
  ingredients: null as unknown as Map<number, { left: number; unit: string; type: string }>,
  fail: false,
}));
function defaultChain() {
  chain.data = {
    spots: [
      { spot_id: 7, spot_name: "Центральний", storages: [{ storage_id: 34 }] },
      { spot_id: 8, spot_name: "Інший", storages: [{ storage_id: 35 }] },
    ],
    storages: [
      { storage_id: 34, storage_name: 'Магазин "Центральний"', delete: "0" },
      { storage_id: 35, storage_name: 'Магазин "Інший"', delete: "0" },
      { storage_id: 54, storage_name: "Списання ХЛІБА", delete: "0" },
    ],
  };
  chain.ingredients = new Map([[1884, { left: 6, unit: "p", type: "2" }]]);
  chain.fail = false;
}
vi.mock("@/lib/writeoffChecks", async (orig) => ({
  ...(await orig<typeof import("@/lib/writeoffChecks")>()),
  loadChainData: vi.fn(async () => {
    if (chain.fail) throw new Error("poster_unavailable");
    return chain.data;
  }),
  loadStorageIngredients: vi.fn(async (storageId: number) => {
    calls.push(`poster.leftovers:${storageId}`);
    return chain.ingredients;
  }),
}));

import { cancelAct, retryAct, submitAct } from "@/lib/writeoffFlow";
import type { WriteoffActor } from "@/lib/writeoffAccess";
import type { ActRow } from "@/lib/writeoffService";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const seller: WriteoffActor = { uid: "u1", isAdmin: false, stores: [{ id: 7, name: "Центральний", kind: "home" }] };
const sub = {
  storeId: 7,
  csid: "11111111-1111-4111-8111-111111111111",
  items: [{ product_id: 833, num: 8 }],
  photo: { bytes: JPEG, mime: "image/jpeg" },
  confirmSecond: false,
};
const admin: WriteoffActor = { uid: "a1", isAdmin: true, stores: seller.stores };

interface FakeMove {
  moving_id: number;
  date: string;
  from_storage: number;
  to_storage: number;
  lines: Array<{ product_id: number; num: number; type: number }>;
  comment: string;
}

/** Poster with state: route reads see what createMoving wrote (and what a test put there). */
function posterDeps() {
  const moves: FakeMove[] = [];
  let stored: Partial<ActRow> = {};
  let nextId = 189512;
  return {
    moves,
    repo: {
      update: vi.fn(async (_id: string, patch: Partial<ActRow>) => { calls.push("db.update"); stored = { ...stored, ...patch }; }),
      read: vi.fn(async () => stored as ActRow),
      movingTakenBy: vi.fn(async (): Promise<string | null> => null),
    },
    photos: { download: vi.fn(async () => JPEG) },
    poster: {
      createMoving: vi.fn(async (body: Record<string, string>): Promise<number | null> => {
        calls.push("poster.create");
        const lines: FakeMove["lines"] = [];
        for (let i = 0; body[`ingredient[${i}][id]`]; i++) {
          lines.push({ product_id: Number(body[`ingredient[${i}][id]`]), num: Number(body[`ingredient[${i}][num]`]), type: 2 });
        }
        const id = nextId++;
        moves.push({ moving_id: id, date: body["moving[date]"], from_storage: Number(body["moving[from_storage]"]), to_storage: Number(body["moving[to_storage]"]), lines, comment: body["moving[comment]"] });
        return id;
      }),
      listMoves: vi.fn(async (_day: string) => {
        calls.push("poster.route");
        return moves.map((m) => ({ moving_id: m.moving_id, date: m.date, from_storage: m.from_storage, to_storage: m.to_storage, deleted: false, comment: m.comment }));
      }),
      getMove: vi.fn(async (id: number) => {
        const m = moves.find((x) => x.moving_id === id);
        return m ? { moving_id: m.moving_id, date: m.date, deleted: false, from_storage: m.from_storage, to_storage: m.to_storage, lines: m.lines } : null;
      }),
    },
    telegram: null,
    buildCaption: () => "c",
    dryRun: false,
    linkFor: () => null,
    storeName: "Центральний",
    now: () => new Date("2026-12-03T16:42:00Z"),
  };
}

/** A moving store 34 → 54 already in Poster that day. */
function routeMove(over: Partial<FakeMove> = {}): FakeMove {
  return { moving_id: 900, date: "2026-12-03 12:10:00", from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 3, type: 2 }], comment: "", ...over };
}

function storedAct(over: Partial<ActRow> = {}): ActRow {
  return {
    id: "3f9a12c0-5b1e-4c7a-9d2e-000000000001", act_code: "3F9A12C0", store_id: 7, from_storage_id: 34,
    to_storage_id: 54, created_by: "u1", source: "home_store", client_submission_id: sub.csid, status: "failed",
    dry_run: false, moving_date: "2026-12-03 18:42:00", poster_moving_id: null,
    lines: [{ product_id: 833, ingredient_id: 1884, name: "Багет", unit: "шт", category: "Х", num: 8, left_before: 6, over_stock: true }],
    total_qty: 8, over_stock_count: 1, photo_path: "7/2026-12-03/a.jpg", photo_mime: "image/jpeg",
    photo_deleted_at: null, tg_message_id: null, tg_notified_at: null, tg_attempts: 0, attempts: 1,
    last_error: "poster_rejected", created_at: "2026-12-03T16:42:00Z", posted_at: null, ...over,
  };
}

let deps: ReturnType<typeof posterDeps>;
beforeEach(() => {
  calls.length = 0;
  defaultChain();
  vi.clearAllMocks();
  deps = posterDeps();
  runtime.buildWriteoffDeps.mockReturnValue(deps);
  runtime.findActBy.mockResolvedValue(null);
  runtime.insertAct.mockImplementation(async () => { calls.push("db.insert"); return "ok"; });
  runtime.uploadActPhoto.mockImplementation(async () => { calls.push("photo.upload"); return true; });
  runtime.claimAct.mockImplementation(async () => { calls.push("db.claim"); return true; });
  runtime.updateAct.mockImplementation(async () => { calls.push("db.update"); });
  runtime.cancelActRow.mockImplementation(async () => { calls.push("db.cancel"); return true; });
  runtime.openActsOfStore.mockResolvedValue([]);
});

describe("submitAct", () => {
  it("order: chain → route read → insert → photo → route read → ONE Poster moving → acceptance reads", async () => {
    const res = await submitAct({}, "tok", seller, sub, new Date("2026-12-03T16:42:00Z"));
    expect(calls).toEqual([
      "poster.leftovers:34",
      "poster.route", // pre-check: route empty today
      "db.insert",
      "photo.upload",
      "poster.route", // right before the POST
      "poster.create",
      "poster.route", // acceptance: exactly one moving, ours
      "db.update",
    ]);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, status: "posted", moving_id: 189512, total_qty: 8, over_stock_count: 1 });
    const inserted = runtime.insertAct.mock.calls[0][1];
    expect(inserted).toMatchObject({ store_id: 7, from_storage_id: 34, to_storage_id: 54, source: "home_store", status: "posting", moving_date: "2026-12-03 18:42:00" });
    expect(inserted.lines[0]).toMatchObject({ left_before: 6, over_stock: true });
    expect(inserted.photo_path).toMatch(/^7\/2026-12-03\/[0-9a-f-]{36}\.jpg$/);
  });

  it("photo upload fails → act failed, Poster NOT called", async () => {
    runtime.uploadActPhoto.mockResolvedValue(false);
    const res = await submitAct({}, "tok", seller, sub);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("photo_storage_failed");
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
    expect(runtime.updateAct).toHaveBeenCalledWith({}, expect.any(String), { status: "failed", last_error: "photo_upload_failed" });
  });

  it("store the seller is not attached to → 403, nothing written", async () => {
    const res = await submitAct({}, "tok", seller, { ...sub, storeId: 99 });
    expect(res.status).toBe(403);
    expect(runtime.insertAct).not.toHaveBeenCalled();
  });

  it("product outside categories 36/38 → 422, nothing written", async () => {
    const res = await submitAct({}, "tok", seller, { ...sub, items: [{ product_id: 1, num: 1 }] });
    expect(res.status).toBe(422);
    expect(runtime.insertAct).not.toHaveBeenCalled();
  });

  it("same client_submission_id already posted → same result, no new moving", async () => {
    runtime.findActBy.mockResolvedValue(storedAct({ status: "posted", poster_moving_id: 189512, last_error: null }));
    const res = await submitAct({}, "tok", seller, sub);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ duplicate: true, moving_id: 189512 });
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
    expect(runtime.insertAct).not.toHaveBeenCalled();
  });

  it("same id still posting (fresh) → 409 in_progress", async () => {
    runtime.findActBy.mockResolvedValue(storedAct({ status: "posting", updated_at: new Date().toISOString() }));
    expect((await submitAct({}, "tok", seller, sub)).status).toBe(409);
  });

  it("same id failed → retried (claim + one create), not 'already processing' (old bug)", async () => {
    runtime.findActBy.mockResolvedValue(storedAct());
    const res = await submitAct({}, "tok", seller, sub);
    expect(calls).toContain("db.claim");
    expect(deps.poster.createMoving).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
  });

  it("another act of this store is still open → 409 open_act_exists, nothing written, Poster untouched", async () => {
    runtime.openActsOfStore.mockResolvedValue([{ act_code: "AAAA0001", status: "uncertain" }]);
    const res = await submitAct({}, "tok", seller, sub);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "open_act_exists", open_acts: [{ act_code: "AAAA0001" }] });
    expect(runtime.insertAct).not.toHaveBeenCalled();
    expect(deps.poster.listMoves).not.toHaveBeenCalled();
  });

  it("another act of the store won the insert race (one open act per store, 063) → 409 open_act_exists, no Poster write", async () => {
    runtime.insertAct.mockResolvedValue("duplicate");
    runtime.openActsOfStore.mockResolvedValueOnce([]).mockResolvedValueOnce([{ act_code: "BBBB0002", status: "posting" }]);
    const res = await submitAct({}, "tok", seller, sub);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "open_act_exists", open_acts: [{ act_code: "BBBB0002" }] });
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });

  it("parallel insert race → 409, no Poster call", async () => {
    runtime.insertAct.mockResolvedValue("duplicate");
    runtime.findActBy.mockResolvedValueOnce(null).mockResolvedValueOnce(storedAct({ status: "posting" }));
    const res = await submitAct({}, "tok", seller, sub);
    expect(res.status).toBe(409);
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });

  it("table missing (061 not applied) → 503 not_installed", async () => {
    runtime.findActBy.mockRejectedValue(new Error("not_installed"));
    const res = await submitAct({}, "tok", seller, sub);
    expect(res).toEqual({ status: 503, body: { error: "not_installed" } });
  });
});

describe("verification chain (spot → storage → «Списання ХЛІБА» → products in pieces)", () => {
  function expectNothingWritten() {
    expect(runtime.insertAct).not.toHaveBeenCalled();
    expect(runtime.uploadActPhoto).not.toHaveBeenCalled();
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  }

  it("Героїв Майдану shape: spot → storage «Магазин Героїв Майдану» → 54 passes", async () => {
    chain.data.spots.push({ spot_id: 9, spot_name: "Героїв Майдану", storages: [{ storage_id: 5 }] });
    chain.data.storages.push({ storage_id: 5, storage_name: 'Магазин "Героїв Майдану"', delete: "0" });
    const admin: WriteoffActor = { uid: "a1", isAdmin: true, stores: [{ id: 9, name: "Героїв Майдану", kind: "home" }] };
    const res = await submitAct({}, "tok", admin, { ...sub, storeId: 9 });
    expect(res.status).toBe(200);
    expect(runtime.insertAct.mock.calls[0][1]).toMatchObject({ store_id: 9, from_storage_id: 5, to_storage_id: 54, source: "admin" });
  });

  it("store name trailing spaces / quotes do not matter («Берегомет »)", async () => {
    chain.data.spots[0] = { spot_id: 7, spot_name: "  Центральний ", storages: [{ storage_id: 34 }] };
    const res = await submitAct({}, "tok", { ...seller, stores: [{ id: 7, name: "Центральний ", kind: "home" }] }, sub);
    expect(res.status).toBe(200);
  });

  it.each([
    ["spot missing in Poster", () => { chain.data.spots = chain.data.spots.filter((s) => (s as { spot_id: number }).spot_id !== 7); }, "spot_not_found"],
    ["spot is another store (id drift)", () => { (chain.data.spots[0] as { spot_name: string }).spot_name = "Кварц"; }, "spot_name_mismatch"],
    ["spot has no storage", () => { (chain.data.spots[0] as { storages: unknown[] }).storages = []; }, "storage_unmapped"],
    ["spot has two storages", () => { (chain.data.spots[0] as { storages: unknown[] }).storages = [{ storage_id: 34 }, { storage_id: 35 }]; }, "storage_unmapped"],
    ["store storage deleted", () => { (chain.data.storages[0] as { delete: string }).delete = "1"; }, "storage_not_found"],
    ["spot points to another store's storage", () => { (chain.data.spots[0] as { storages: unknown[] }).storages = [{ storage_id: 35 }]; }, "storage_name_mismatch"],
    ["«Списання ХЛІБА» renamed", () => { (chain.data.storages[2] as { storage_name: string }).storage_name = "Списання ТОРТІВ"; }, "destination_invalid"],
    ["«Списання ХЛІБА» deleted", () => { (chain.data.storages[2] as { delete: string }).delete = "1"; }, "destination_invalid"],
    ["«Списання ХЛІБА» missing", () => { chain.data.storages.pop(); }, "destination_invalid"],
    ["product not on the store storage", () => { chain.ingredients = new Map(); }, "product_not_in_storage"],
    ["storage entry is an ingredient, not a product", () => { chain.ingredients = new Map([[1884, { left: 6, unit: "p", type: "1" }]]); }, "product_not_in_storage"],
    ["counted in kg on the storage", () => { chain.ingredients = new Map([[1884, { left: 6, unit: "kg", type: "2" }]]); }, "unit_not_pieces"],
  ])("%s → 409 %s, nothing written, Poster untouched", async (_name, breakIt, error) => {
    breakIt();
    const res = await submitAct({}, "tok", seller, sub);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(error);
    expectNothingWritten();
  });

  it("Poster unreadable during the chain → 502 poster_unavailable, nothing written", async () => {
    chain.fail = true;
    const res = await submitAct({}, "tok", seller, sub);
    expect(res).toEqual({ status: 502, body: { error: "poster_unavailable" } });
    expectNothingWritten();
  });

  it("failing product line reports its product_id", async () => {
    chain.ingredients = new Map([[1884, { left: 6, unit: "kg", type: "2" }]]);
    const res = await submitAct({}, "tok", seller, sub);
    expect(res.body).toMatchObject({ error: "unit_not_pieces", product_id: 833 });
  });

  it("retry: spot now maps to another storage → 409 storage_changed, no claim, no Poster", async () => {
    runtime.findActBy.mockResolvedValue(storedAct({ from_storage_id: 33 }));
    chain.data.storages.push({ storage_id: 33, storage_name: 'Магазин "Центральний"', delete: "0" });
    const res = await submitAct({}, "tok", seller, sub);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("storage_changed");
    expect(runtime.claimAct).not.toHaveBeenCalled();
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });

  it("retry: product meanwhile counted in kg → 409 unit_not_pieces, no claim", async () => {
    chain.ingredients = new Map([[1884, { left: 6, unit: "kg", type: "2" }]]);
    const res = await retryAct({}, "tok", seller, storedAct());
    expect(res.body.error).toBe("unit_not_pieces");
    expect(runtime.claimAct).not.toHaveBeenCalled();
  });

  it("read-back with another minute than the act → verified=false (one moving only)", async () => {
    deps.poster.getMove.mockResolvedValue({ moving_id: 189512, date: "2026-12-03 18:41:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }] });
    const res = await submitAct({}, "tok", seller, sub, new Date("2026-12-03T16:42:00Z"));
    expect(res.body).toMatchObject({ status: "posted", verified: false, last_error: "readback_mismatch" });
    expect(deps.poster.createMoving).toHaveBeenCalledTimes(1);
  });

  it("response of a real post carries the read-back verdict", async () => {
    const res = await submitAct({}, "tok", seller, sub, new Date("2026-12-03T16:42:00Z"));
    expect(res.body).toMatchObject({ status: "posted", verified: true });
  });

});

describe("route of the day before the act is created (store storage → «Списання ХЛІБА»)", () => {
  it("a moving is already there (made by hand) → 409 route_has_moving_today with what is there, nothing written", async () => {
    deps.moves.push(routeMove());
    const res = await submitAct({}, "tok", seller, sub, new Date("2026-12-03T16:42:00Z"));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      error: "route_has_moving_today",
      existing: [{ moving_id: 900, time: "12:10", qty: 3, act_code: null }],
      can_confirm: false,
    });
    expect(runtime.insertAct).not.toHaveBeenCalled();
    expect(runtime.uploadActPhoto).not.toHaveBeenCalled();
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });

  it("our own earlier act is there → reported with its act code", async () => {
    deps.moves.push(routeMove({ comment: "Списання хлібу · Центральний · акт 0A1B2C3D" }));
    const res = await submitAct({}, "tok", seller, sub, new Date("2026-12-03T16:42:00Z"));
    expect(res.body).toMatchObject({ existing: [{ act_code: "0A1B2C3D" }] });
  });

  it("a seller cannot confirm a second write-off, even sending confirm_second", async () => {
    deps.moves.push(routeMove());
    const res = await submitAct({}, "tok", seller, { ...sub, confirmSecond: true }, new Date("2026-12-03T16:42:00Z"));
    expect(res.status).toBe(409);
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });

  it("admin without confirmation → 409 with can_confirm=true", async () => {
    deps.moves.push(routeMove());
    const res = await submitAct({}, "tok", admin, sub, new Date("2026-12-03T16:42:00Z"));
    expect(res.body).toMatchObject({ error: "route_has_moving_today", can_confirm: true });
    expect(runtime.insertAct).not.toHaveBeenCalled();
  });

  it("admin confirmed a second write-off → one moving, verified, the earlier one untouched", async () => {
    deps.moves.push(routeMove());
    const res = await submitAct({}, "tok", admin, { ...sub, confirmSecond: true }, new Date("2026-12-03T16:42:00Z"));
    expect(res.body).toMatchObject({ status: "posted", moving_id: 189512, verified: true });
    expect(deps.poster.createMoving).toHaveBeenCalledTimes(1);
    expect(deps.moves.map((m) => m.moving_id)).toEqual([900, 189512]);
  });

  it("route unreadable → 502 poster_unavailable, nothing written", async () => {
    deps.poster.listMoves.mockRejectedValue(new Error("poster_unavailable"));
    const res = await submitAct({}, "tok", seller, sub);
    expect(res).toEqual({ status: 502, body: { error: "poster_unavailable" } });
    expect(runtime.insertAct).not.toHaveBeenCalled();
  });
});

describe("retryAct", () => {
  it("another seller's act → 403", async () => {
    const res = await retryAct({}, "tok", { ...seller, uid: "u2" }, storedAct());
    expect(res.status).toBe(403);
    expect(runtime.claimAct).not.toHaveBeenCalled();
  });

  it("admin may retry anyone's act", async () => {
    const admin: WriteoffActor = { uid: "a1", isAdmin: true, stores: seller.stores };
    expect((await retryAct({}, "tok", admin, storedAct())).status).toBe(200);
  });

  it("lost claim race → 409, no Poster call", async () => {
    runtime.claimAct.mockResolvedValue(false);
    const res = await retryAct({}, "tok", seller, storedAct());
    expect(res.status).toBe(409);
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });

  it("photo never stored and no photo resent → 409 photo_missing, Poster NOT called", async () => {
    const res = await retryAct({}, "tok", seller, storedAct({ last_error: "photo_upload_failed" }));
    expect(res.body.error).toBe("photo_missing");
    expect(runtime.claimAct).not.toHaveBeenCalled();
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });

  it("photo never stored, resent with the form → uploaded first, then route read, then Poster", async () => {
    await retryAct({}, "tok", seller, storedAct({ last_error: "photo_upload_failed" }), sub.photo);
    expect(calls.slice(0, 5)).toEqual(["poster.leftovers:34", "db.claim", "photo.upload", "poster.route", "poster.create"]);
  });

  it("uncertain act → route read before create", async () => {
    await retryAct({}, "tok", seller, storedAct({ status: "uncertain", last_error: "poster_uncertain" }));
    expect(deps.poster.listMoves.mock.invocationCallOrder[0]).toBeLessThan(deps.poster.createMoving.mock.invocationCallOrder[0]);
  });

  it("uncertain act whose moving is in Poster after all → adopted, NO second moving", async () => {
    deps.moves.push(routeMove({ moving_id: 777, date: "2026-12-03 18:42:00", lines: [{ product_id: 833, num: 8, type: 2 }], comment: "Списання хлібу · Центральний · акт 3F9A12C0" }));
    const res = await retryAct({}, "tok", seller, storedAct({ status: "uncertain", last_error: "poster_uncertain" }));
    expect(res.body).toMatchObject({ status: "posted", moving_id: 777, verified: true });
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });

  it.each(["poster_rejected", "poster_uncertain", "stuck_posting"])(
    "after a POST attempt (%s) less than a minute ago → 409 retry_too_soon, no claim, Poster untouched",
    async (lastError) => {
      const act = storedAct({ status: "uncertain", last_error: lastError, updated_at: new Date(Date.now() - 10_000).toISOString() });
      const res = await retryAct({}, "tok", seller, act);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("retry_too_soon");
      expect(Number(res.body.retry_after_s)).toBeGreaterThan(40);
      expect(runtime.claimAct).not.toHaveBeenCalled();
      expect(deps.poster.listMoves).not.toHaveBeenCalled();
    },
  );

  it("chain failure (no POST attempt) may be retried at once", async () => {
    const act = storedAct({ last_error: "check_failed", updated_at: new Date(Date.now() - 5_000).toISOString() });
    expect((await retryAct({}, "tok", seller, act)).status).toBe(200);
  });

  it("posting left by a dead request (>10 min) → handled as uncertain: claim from posting, route read first", async () => {
    const act = storedAct({ status: "posting", last_error: null, updated_at: new Date(Date.now() - 11 * 60_000).toISOString() });
    const res = await retryAct({}, "tok", seller, act);
    expect(runtime.claimAct).toHaveBeenCalledWith({}, act, "posting");
    expect(deps.poster.listMoves).toHaveBeenCalled();
    expect(res.status).toBe(200);
  });

  it("retry onto a route that has a foreign moving → stops route_conflict, NO create", async () => {
    deps.moves.push(routeMove());
    const res = await retryAct({}, "tok", seller, storedAct());
    expect(res.body).toMatchObject({ ok: false, error: "route_conflict" });
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });
});

describe("cancelled acts", () => {
  it("retry of a cancelled act → 409 cancelled, no claim, Poster NOT called", async () => {
    const res = await retryAct({}, "tok", seller, storedAct({ status: "cancelled" }));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("cancelled");
    expect(runtime.claimAct).not.toHaveBeenCalled();
    expect(deps.poster.createMoving).not.toHaveBeenCalled();
  });

  it("resubmitting the same client_submission_id of a cancelled act → 409, nothing written", async () => {
    runtime.findActBy.mockResolvedValue(storedAct({ status: "cancelled" }));
    const res = await submitAct({}, "tok", seller, sub, new Date("2026-12-03T16:42:00Z"));
    expect(res.status).toBe(409);
    expect(calls).toEqual([]);
  });
});

describe("cancelAct", () => {
  it("author cancels a failed act → 200 cancelled, Poster never touched", async () => {
    const res = await cancelAct({}, seller, storedAct());
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("cancelled");
    expect(runtime.cancelActRow).toHaveBeenCalledWith({}, storedAct().id, "u1", "failed");
    expect(runtime.buildWriteoffDeps).not.toHaveBeenCalled();
  });

  it("act whose photo never got stored (failed) can be cancelled", async () => {
    expect((await cancelAct({}, seller, storedAct({ last_error: "photo_upload_failed" }))).status).toBe(200);
  });

  it("uncertain act → 409 not_cancellable (moving may exist in Poster)", async () => {
    const res = await cancelAct({}, seller, storedAct({ status: "uncertain" }));
    expect(res.body.error).toBe("not_cancellable");
    expect(runtime.cancelActRow).not.toHaveBeenCalled();
  });

  it("posted / posting acts → 409 not_cancellable", async () => {
    for (const status of ["posted", "posting"] as const) {
      expect((await cancelAct({}, seller, storedAct({ status }))).body.error).toBe("not_cancellable");
    }
    expect(runtime.cancelActRow).not.toHaveBeenCalled();
  });

  it("another seller's act → 403; admin may cancel", async () => {
    expect((await cancelAct({}, { ...seller, uid: "u2" }, storedAct())).status).toBe(403);
    expect((await cancelAct({}, admin, storedAct())).status).toBe(200);
    expect(runtime.cancelActRow).toHaveBeenLastCalledWith({}, storedAct().id, "a1", "failed");
  });

  it("store no longer available to the seller → 403", async () => {
    expect((await cancelAct({}, seller, storedAct({ store_id: 99 }))).status).toBe(403);
  });

  it("retry claimed the act meanwhile (CAS lost) → 409 in_progress", async () => {
    runtime.cancelActRow.mockResolvedValue(false);
    expect((await cancelAct({}, seller, storedAct())).body.error).toBe("in_progress");
  });

  it("already cancelled → idempotent 200", async () => {
    const res = await cancelAct({}, seller, storedAct({ status: "cancelled" }));
    expect(res.status).toBe(200);
    expect(runtime.cancelActRow).not.toHaveBeenCalled();
  });

  it("with Poster: the act's moving is there after all → 409 moving_exists, NOT cancelled", async () => {
    deps.moves.push(routeMove({ date: "2026-12-03 18:42:00", lines: [{ product_id: 833, num: 8, type: 2 }], comment: "акт 3F9A12C0" }));
    const res = await cancelAct({}, seller, storedAct(), "tok");
    expect(res.body.error).toBe("moving_exists");
    expect(runtime.cancelActRow).not.toHaveBeenCalled();
  });

  it("with Poster: route has no such moving → cancelled", async () => {
    deps.moves.push(routeMove()); // another moving, not this act's
    expect((await cancelAct({}, seller, storedAct(), "tok")).status).toBe(200);
  });

  it("with Poster unreadable → 502, NOT cancelled", async () => {
    deps.poster.listMoves.mockRejectedValue(new Error("poster_unavailable"));
    expect((await cancelAct({}, seller, storedAct(), "tok")).status).toBe(502);
    expect(runtime.cancelActRow).not.toHaveBeenCalled();
  });

  it("uncertain stopped on route_conflict: admin may cancel (from uncertain), seller may not", async () => {
    const act = storedAct({ status: "uncertain", last_error: "route_conflict" });
    expect((await cancelAct({}, seller, act, "tok")).body.error).toBe("not_cancellable");
    expect((await cancelAct({}, admin, act, "tok")).status).toBe(200);
    expect(runtime.cancelActRow).toHaveBeenLastCalledWith({}, act.id, "a1", "uncertain");
  });

  it("table missing → 503 not_installed", async () => {
    runtime.cancelActRow.mockRejectedValue(new Error("not_installed"));
    expect((await cancelAct({}, seller, storedAct())).status).toBe(503);
  });
});
