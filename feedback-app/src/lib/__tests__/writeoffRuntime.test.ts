import { describe, expect, it, vi } from "vitest";
import { buildWriteoffDeps, claimAct } from "@/lib/writeoffRuntime";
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

describe("authorName — the users read behind the comment", () => {
  function usersDb(result: { data: unknown; error: unknown }) {
    const b = { select: vi.fn(() => b), eq: vi.fn(() => b), maybeSingle: vi.fn(async () => result) };
    return { from: vi.fn(() => b) } as never;
  }

  it("S01b PostgREST error → null (comment without author)", async () => {
    const d = buildWriteoffDeps(usersDb({ data: null, error: { code: "57014" } }), "t", "X");
    expect(await d.authorName!("u1")).toBeNull();
  });

  it("S09b blank full_name → null", async () => {
    const d = buildWriteoffDeps(usersDb({ data: { full_name: "   " }, error: null }), "t", "X");
    expect(await d.authorName!("u1")).toBeNull();
  });

  it("S20 decided 2026-12-06: the comment takes full_name (real name), not display_label", async () => {
    const d = buildWriteoffDeps(usersDb({ data: { full_name: "Повне Ім'я", display_label: "Як в додатку" }, error: null }), "t", "X");
    expect(await d.authorName!("u1")).toBe("Повне Ім'я");
  });
});
