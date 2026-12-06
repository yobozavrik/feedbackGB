import { describe, expect, it } from "vitest";
import {
  draftDisposition,
  isDraftStale,
  isWriteoffDraft,
  kyivDay,
  restoreQuantities,
  WRITEOFF_REQUEST_TIMEOUT_MS,
} from "@/lib/writeoffDraft";

const r = (status: number, body: Record<string, unknown>) => ({ status, body });

describe("draftDisposition — when the phone may forget the act", () => {
  it("no answer (network down / timeout) → keep", () => {
    expect(draftDisposition(null)).toBe("keep");
  });

  it("act posted → drop", () => {
    expect(draftDisposition(r(200, { ok: true, act_id: "a" }))).toBe("drop");
  });

  it("act stored on the server but not posted (uncertain, failed, in_progress) → drop, «Мої акти» take over", () => {
    expect(draftDisposition(r(502, { error: "poster_uncertain", act_id: "a", status: "uncertain" }))).toBe("drop");
    expect(draftDisposition(r(409, { error: "in_progress", act_id: "a" }))).toBe("drop");
  });

  it("server refused the act (route busy, open act, chain) → drop", () => {
    expect(draftDisposition(r(409, { error: "route_has_moving_today" }))).toBe("drop");
    expect(draftDisposition(r(409, { error: "open_act_exists" }))).toBe("drop");
    expect(draftDisposition(r(422, { error: "product_not_allowed" }))).toBe("drop");
  });

  it("server or Poster unavailable before the act was stored → keep", () => {
    expect(draftDisposition(r(502, { error: "poster_unavailable" }))).toBe("keep");
    expect(draftDisposition(r(503, { error: "db_error" }))).toBe("keep");
    expect(draftDisposition(r(504, {}))).toBe("keep");
  });

  it("final 5xx (write-off switched off, table missing) → drop", () => {
    expect(draftDisposition(r(503, { error: "writeoff_disabled" }))).toBe("drop");
    expect(draftDisposition(r(503, { error: "not_installed" }))).toBe("drop");
  });
});

describe("isDraftStale — the Kyiv day rule", () => {
  it("same Kyiv day → fresh", () => {
    expect(isDraftStale({ saved_at: "2026-12-06T08:00:00Z" }, new Date("2026-12-06T21:30:00Z"))).toBe(false);
  });

  it("after Kyiv midnight (22:00 UTC in winter) → stale", () => {
    expect(isDraftStale({ saved_at: "2026-12-06T21:50:00Z" }, new Date("2026-12-06T22:05:00Z"))).toBe(true);
  });

  it("broken timestamp → stale", () => {
    expect(isDraftStale({ saved_at: "nope" }, new Date())).toBe(true);
  });

  it("kyivDay uses Kyiv, not UTC", () => {
    expect(kyivDay(new Date("2026-12-06T22:30:00Z"))).toBe("2026-12-07");
  });
});

describe("restoreQuantities", () => {
  it("keeps items still in the catalog, reports the rest by name", () => {
    const d = { items: [{ product_id: 1, num: 3, name: "Багет" }, { product_id: 2, num: 1, name: "Пиріжок" }] };
    expect(restoreQuantities(d, new Set([1]))).toEqual({ qty: { 1: 3 }, missing: ["Пиріжок"] });
  });

  it("drops broken quantities", () => {
    const d = { items: [{ product_id: 1, num: 0, name: "A" }, { product_id: 2, num: 1.5, name: "B" }] };
    expect(restoreQuantities(d, new Set([1, 2]))).toEqual({ qty: {}, missing: ["A", "B"] });
  });
});

describe("isWriteoffDraft", () => {
  const good = {
    uid: "u", csid: "c", store_id: 3, store_name: "Кварц", items: [], total_qty: 0,
    photo: new Blob(["x"], { type: "image/jpeg" }), saved_at: "2026-12-06T10:00:00Z", sent: true,
  };
  it("accepts a stored draft", () => expect(isWriteoffDraft(good)).toBe(true));
  it("rejects a draft without a photo or with a wrong shape", () => {
    expect(isWriteoffDraft({ ...good, photo: "data:" })).toBe(false);
    expect(isWriteoffDraft({ ...good, sent: "yes" })).toBe(false);
    expect(isWriteoffDraft(null)).toBe(false);
  });
});

it("request timeout leaves room for the server's own Poster reads", () => {
  expect(WRITEOFF_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
});
