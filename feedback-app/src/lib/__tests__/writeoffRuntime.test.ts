import { describe, expect, it, vi } from "vitest";
import { claimAct } from "@/lib/writeoffRuntime";
import type { ActRow } from "@/lib/writeoffService";

/** Minimal PostgREST builder: records .eq() filters, answers with `rows`. */
function fakeDb(rows: unknown[]) {
  const eqs: Array<[string, unknown]> = [];
  const builder = {
    update: vi.fn(() => builder),
    eq: vi.fn((col: string, val: unknown) => { eqs.push([col, val]); return builder; }),
    select: vi.fn(async () => ({ data: rows, error: null })),
  };
  return { db: { from: vi.fn(() => builder) } as never, eqs };
}

const base = { id: "a1", attempts: 1, status: "posting", updated_at: "2026-12-04T14:41:21.16+00:00" } as ActRow;

describe("claimAct — compare-and-set", () => {
  it("stale posting → posting: updated_at is part of the CAS (two retries never both win)", async () => {
    const { db, eqs } = fakeDb([{ id: "a1" }]);
    expect(await claimAct(db, base, "posting")).toBe(true);
    expect(eqs).toEqual([["id", "a1"], ["status", "posting"], ["updated_at", base.updated_at]]);
  });

  it("row changed meanwhile → false", async () => {
    const { db } = fakeDb([]);
    expect(await claimAct(db, base, "posting")).toBe(false);
  });

  it("posting without a known updated_at → refused, never a blind claim", async () => {
    const { db } = fakeDb([{ id: "a1" }]);
    expect(await claimAct(db, { ...base, updated_at: undefined }, "posting")).toBe(false);
  });
});
