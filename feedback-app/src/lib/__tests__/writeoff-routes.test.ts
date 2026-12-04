import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: { uid: "u1", role: "seller" } as { uid: string; role: string } | null,
  row: null as Record<string, unknown> | null,
  signed: "https://storage.example/signed" as string | null,
}));

vi.mock("next/headers", () => ({ cookies: () => ({ get: () => ({ value: "tok" }) }) }));
vi.mock("@/lib/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/session")>()),
  verifySession: vi.fn(async () => state.session),
}));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/supabase", () => ({
  getServerSupabase: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.row, error: null }) }) }),
    }),
    storage: {
      from: () => ({
        createSignedUrl: async () =>
          state.signed ? { data: { signedUrl: state.signed }, error: null } : { data: null, error: { name: "x" } },
      }),
    },
  }),
}));
vi.mock("@/lib/poster", async (orig) => ({
  ...(await orig<typeof import("@/lib/poster")>()),
  getPosterToken: () => "tok",
}));
const submitAct = vi.hoisted(() => vi.fn());
const cancelAct = vi.hoisted(() => vi.fn());
const retryAct = vi.hoisted(() => vi.fn());
vi.mock("@/lib/writeoffFlow", () => ({ submitAct, cancelAct, retryAct }));
vi.mock("@/lib/writeoffAccess", async (orig) => ({
  ...(await orig<typeof import("@/lib/writeoffAccess")>()),
  loadWriteoffActor: vi.fn(async () => ({ uid: "u1", isAdmin: false, stores: [{ id: 7, name: "Ц", kind: "home" }] })),
}));

import { POST } from "@/app/api/writeoff/route";
import { GET as photoLink } from "@/app/api/r/writeoff/[id]/route";
import { POST as cancelRoute } from "@/app/api/writeoff/[id]/cancel/route";
import { POST as retryRoute } from "@/app/api/writeoff/[id]/retry/route";
import { writeoffEnabled } from "@/lib/writeoffRuntime";
import { loadWriteoffActor } from "@/lib/writeoffAccess";
import { middleware } from "@/middleware";
import { NextRequest } from "next/server";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const CSID = "11111111-1111-4111-8111-111111111111";

function form(over: Record<string, string | Blob | null> = {}) {
  const f = new FormData();
  const base: Record<string, string | Blob | null> = {
    store_id: "7",
    client_submission_id: CSID,
    items: JSON.stringify([{ product_id: 833, num: 8 }]),
    photo: new Blob([JPEG], { type: "image/jpeg" }),
    ...over,
  };
  for (const [k, v] of Object.entries(base)) if (v != null) f.set(k, v);
  return new Request("http://local/api/writeoff", { method: "POST", body: f });
}

beforeEach(() => {
  // Routes below exercise the enabled path; the kill switch has its own block.
  vi.stubEnv("BREAD_WRITEOFF_ENABLED", "1");
  state.session = { uid: "u1", role: "seller" };
  state.row = null;
  state.signed = "https://storage.example/signed";
  submitAct.mockReset();
  submitAct.mockResolvedValue({ status: 200, body: { ok: true } });
  cancelAct.mockReset();
  cancelAct.mockResolvedValue({ status: 200, body: { ok: true, status: "cancelled" } });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("kill switch BREAD_WRITEOFF_ENABLED (creating Poster movings is frozen by default)", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["0", false],
    ["false", false],
    ["1", true],
    ["true", true],
  ])("BREAD_WRITEOFF_ENABLED=%j → enabled=%s", (value, expected) => {
    if (value === undefined) vi.stubEnv("BREAD_WRITEOFF_ENABLED", undefined as unknown as string);
    else vi.stubEnv("BREAD_WRITEOFF_ENABLED", value);
    expect(writeoffEnabled()).toBe(expected);
  });

  it("unset → POST /api/writeoff answers 503 writeoff_disabled and never reaches the flow", async () => {
    vi.stubEnv("BREAD_WRITEOFF_ENABLED", undefined as unknown as string);
    const res = await POST(form());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "writeoff_disabled" });
    expect(submitAct).not.toHaveBeenCalled();
  });

  it("unset → POST /api/writeoff/<id>/retry answers 503 and never reaches the flow", async () => {
    vi.stubEnv("BREAD_WRITEOFF_ENABLED", undefined as unknown as string);
    const res = await retryRoute(new Request("http://local/x", { method: "POST" }), { params: { id: CSID } });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "writeoff_disabled" });
    expect(retryAct).not.toHaveBeenCalled();
  });

  it("still 401 without a session, even when disabled", async () => {
    vi.stubEnv("BREAD_WRITEOFF_ENABLED", "0");
    state.session = null;
    expect((await POST(form())).status).toBe(401);
  });

  it("disabled, but the actor is an admin (role from the DB) → POST reaches the flow", async () => {
    vi.stubEnv("BREAD_WRITEOFF_ENABLED", undefined as unknown as string);
    vi.mocked(loadWriteoffActor).mockResolvedValueOnce({
      uid: "u1",
      isAdmin: true,
      stores: [{ id: 7, name: "Ц", kind: "home" }],
    } as Awaited<ReturnType<typeof loadWriteoffActor>>);
    const res = await POST(form());
    expect(res.status).toBe(200);
    expect(submitAct).toHaveBeenCalledTimes(1);
  });

  it("disabled, admin → retry passes the switch (then 404 for an unknown act, not 503)", async () => {
    vi.stubEnv("BREAD_WRITEOFF_ENABLED", undefined as unknown as string);
    vi.mocked(loadWriteoffActor).mockResolvedValueOnce({
      uid: "u1",
      isAdmin: true,
      stores: [{ id: 7, name: "Ц", kind: "home" }],
    } as Awaited<ReturnType<typeof loadWriteoffActor>>);
    const res = await retryRoute(new Request("http://local/x", { method: "POST" }), { params: { id: CSID } });
    expect(res.status).toBe(404);
  });

  it("a seller cookie claiming admin does not help: the switch uses the DB actor", async () => {
    vi.stubEnv("BREAD_WRITEOFF_ENABLED", undefined as unknown as string);
    state.session = { uid: "u1", role: "admin" };
    const res = await POST(form());
    expect(res.status).toBe(503);
    expect(submitAct).not.toHaveBeenCalled();
  });
});

describe("POST /api/writeoff", () => {
  it("no session → 401", async () => {
    state.session = null;
    expect((await POST(form())).status).toBe(401);
  });

  it("JSON body (old client) → 400 invalid_body", async () => {
    const res = await POST(new Request("http://local/api/writeoff", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_body" });
  });

  it.each([
    [{ photo: null }, 400, "photo_required"],
    [{ photo: new Blob([new TextEncoder().encode("<svg/>")]) }, 400, "invalid_photo_type"],
    [{ store_id: "abc" }, 400, "invalid_store"],
    [{ client_submission_id: "nope" }, 400, "invalid_submission_id"],
    [{ items: "[]" }, 400, "invalid_items"],
    [{ items: "not json" }, 400, "invalid_items"],
    [{ items: JSON.stringify([{ product_id: 833, num: 1.5 }]) }, 400, "invalid_line"],
    [{ items: JSON.stringify([{ product_id: 833, num: 0 }]) }, 400, "invalid_line"],
    [{ items: JSON.stringify([{ product_id: 833, num: 10001 }]) }, 400, "invalid_line"],
  ])("rejects %o → %i %s, flow not called", async (over, status, error) => {
    const res = await POST(form(over as Record<string, string | Blob | null>));
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
    expect(submitAct).not.toHaveBeenCalled();
  });

  it("photo over 2 MB → 413", async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 70 * 1024);
    big.set(JPEG);
    const res = await POST(form({ photo: new Blob([big]) }));
    expect(res.status).toBe(413);
    expect(submitAct).not.toHaveBeenCalled();
  });

  it("valid multipart → flow gets parsed items and sniffed mime", async () => {
    const res = await POST(form());
    expect(res.status).toBe(200);
    const sub = submitAct.mock.calls[0][3];
    expect(sub).toMatchObject({ storeId: 7, csid: CSID, items: [{ product_id: 833, num: 8 }] });
    expect(sub.photo.mime).toBe("image/jpeg");
  });
});

describe("GET /api/r/writeoff/<id>", () => {
  const id = "3f9a12c0-5b1e-4c7a-9d2e-000000000001";
  const req = new Request(`http://local/api/r/writeoff/${id}`);

  it("bad id → 400", async () => {
    expect((await photoLink(req, { params: { id: "x" } })).status).toBe(400);
  });

  it("unknown act → 404 page", async () => {
    const res = await photoLink(req, { params: { id } });
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("Акт не знайдено");
  });

  it("live photo → 302 to a signed URL", async () => {
    state.row = { act_code: "3F9A12C0", photo_path: "7/d/a.jpg", photo_deleted_at: null };
    const res = await photoLink(req, { params: { id } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://storage.example/signed");
  });

  it("photo deleted after 90 days → 410 «Фото видалено» page with act code", async () => {
    state.row = { act_code: "3F9A12C0", photo_path: "7/d/a.jpg", photo_deleted_at: "2027-03-01T00:00:00Z" };
    const res = await photoLink(req, { params: { id } });
    expect(res.status).toBe(410);
    const html = await res.text();
    expect(html).toContain("Фото видалено");
    expect(html).toContain("3F9A12C0");
  });
});

describe("POST /api/writeoff/<id>/cancel", () => {
  const ID = "3f9a12c0-5b1e-4c7a-9d2e-000000000001";
  const call = (id: string) => cancelRoute(new Request(`http://local/api/writeoff/${id}/cancel`, { method: "POST" }), { params: { id } });

  it("no session → 401", async () => {
    state.session = null;
    expect((await call(ID)).status).toBe(401);
    expect(cancelAct).not.toHaveBeenCalled();
  });

  it("bad id → 400; unknown act → 404", async () => {
    expect((await call("nope")).status).toBe(400);
    expect((await call(ID)).status).toBe(404);
    expect(cancelAct).not.toHaveBeenCalled();
  });

  it("found → delegates to cancelAct and passes its status through", async () => {
    state.row = { id: ID, store_id: 7, status: "failed", lines: [], created_by: "u1" };
    cancelAct.mockResolvedValue({ status: 409, body: { error: "not_cancellable" } });
    const res = await call(ID);
    expect(res.status).toBe(409);
    expect(cancelAct.mock.calls[0][2]).toMatchObject({ id: ID, status: "failed", store_id: 7 });
  });
});

describe("middleware", () => {
  it("lets /api/r/writeoff through without a session (link from Poster)", async () => {
    state.session = null;
    const res = await middleware(new NextRequest("http://local/api/r/writeoff/3f9a12c0-5b1e-4c7a-9d2e-000000000001"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("still blocks /api/writeoff without a session", async () => {
    state.session = null;
    const res = await middleware(new NextRequest("http://local/api/writeoff/mine"));
    expect(res.status).toBe(401);
  });
});
