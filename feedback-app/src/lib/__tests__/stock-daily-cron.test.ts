import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  calls: [] as { final: boolean; now: Date }[],
  fail: false,
}));

vi.mock("@/lib/supabase", () => ({ getServerSupabase: () => ({ from: () => ({}) }) }));
vi.mock("@/lib/poster", () => ({ getPosterToken: () => "tok" }));
vi.mock("@/lib/stockDaily", async (orig) => ({
  ...(await orig<typeof import("@/lib/stockDaily")>()),
  supabaseStockDailyRepo: () => ({}),
  runStockDaily: vi.fn(async (_repo: unknown, _token: string, now: Date, opts: { final: boolean }) => {
    state.calls.push({ final: opts.final, now });
    if (state.fail) throw new Error("db_error:snapshots_upsert");
    return { date: "2026-12-03", stores: 3, attempted: 3, ok: 3, storage_unmapped: 0, failed: 0, notify: "sent", notified: 2 };
  }),
}));

import { GET, fetchCache } from "@/app/api/cron/stock-daily/route";
import { checkCronAuthAny } from "@/lib/cronAuth";

const req = (q = "", token: string | null = "stock-secret") =>
  new Request(`http://local/api/cron/stock-daily${q}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

beforeEach(() => {
  state.calls = [];
  state.fail = false;
  vi.useFakeTimers();
  vi.stubEnv("STOCK_CRON_SECRET", "stock-secret");
  vi.stubEnv("CRON_SECRET", "main-secret");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("/api/cron/stock-daily", () => {
  it("401 without or with a wrong secret", async () => {
    vi.setSystemTime(new Date("2026-12-03T13:00:00Z"));
    expect((await GET(req("", null))).status).toBe(401);
    expect((await GET(req("", "nope"))).status).toBe(401);
    expect(state.calls).toEqual([]);
  });

  it("accepts the dedicated secret and CRON_SECRET", async () => {
    vi.setSystemTime(new Date("2026-12-03T13:00:00Z"));
    expect((await GET(req("", "stock-secret"))).status).toBe(200);
    expect((await GET(req("", "main-secret"))).status).toBe(200);
  });

  it("15:00 Kyiv (winter, 13:00Z): runs, not final", async () => {
    vi.setSystemTime(new Date("2026-12-03T13:00:04Z"));
    const res = await GET(req());
    expect(await res.json()).toMatchObject({ ok: true, final: false, result: { notify: "sent" } });
    expect(state.calls).toHaveLength(1);
  });

  it("15:10 Kyiv (summer, 12:10Z): final run", async () => {
    vi.setSystemTime(new Date("2026-07-03T12:10:00Z"));
    expect(await (await GET(req())).json()).toMatchObject({ final: true });
  });

  it("outside 15:00–15:29 Kyiv: skipped, nothing read", async () => {
    for (const t of ["2026-12-03T12:59:00Z", "2026-12-03T13:30:00Z", "2026-07-03T13:00:00Z"]) {
      vi.setSystemTime(new Date(t));
      expect(await (await GET(req())).json()).toMatchObject({ ok: true, skipped: true });
    }
    expect(state.calls).toEqual([]);
  });

  it("force=1 runs outside the window; final only with final=1", async () => {
    vi.setSystemTime(new Date("2026-12-03T18:00:00Z"));
    expect(await (await GET(req("?force=1"))).json()).toMatchObject({ final: false });
    expect(await (await GET(req("?force=1&final=1"))).json()).toMatchObject({ final: true });
    expect(state.calls).toHaveLength(2);
  });

  it("500 with the db error code when the run fails", async () => {
    vi.setSystemTime(new Date("2026-12-03T13:00:00Z"));
    state.fail = true;
    const res = await GET(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "db_error:snapshots_upsert" });
  });
});

describe("checkCronAuthAny", () => {
  const r = (h?: string) => new Request("http://x", { headers: h ? { authorization: h } : {} });

  it("ignores unset secrets and never matches an empty token", () => {
    expect(checkCronAuthAny(r("Bearer "), ["", undefined, "s"])).toMatchObject({ ok: false, status: 401 });
    expect(checkCronAuthAny(r("Bearer s"), [undefined, "s"])).toEqual({ ok: true });
    expect(checkCronAuthAny(r("s"), ["s"])).toMatchObject({ ok: false });
  });

  it("fails closed in production when no secret is configured", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(checkCronAuthAny(r(), [undefined, ""])).toEqual({
      ok: false,
      status: 503,
      error: "cron_secret_not_configured",
    });
  });
});

describe("stock-daily route caching", () => {
  // Without this, Next 14 keeps the route's Supabase GETs in the Data Cache and
  // a second run of the day sees the first run's (empty) row list.
  it("never caches fetches", () => {
    expect(fetchCache).toBe("force-no-store");
  });
});
