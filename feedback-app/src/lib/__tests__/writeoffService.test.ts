import { describe, expect, it, vi } from "vitest";
import { PosterApiError } from "@/lib/poster";
import {
  actCodeFor,
  buildMovingComment,
  computeLines,
  findExistingMoving,
  kyivDayStart,
  kyivMovingDate,
  movingBody,
  photoPathFor,
  processAct,
  sniffImage,
  type ActRow,
  type WriteoffDeps,
} from "@/lib/writeoffService";
import { buildWriteoffCaption, TELEGRAM_CAPTION_LIMIT } from "@/lib/breadWriteoffTelegram";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);

function act(over: Partial<ActRow> = {}): ActRow {
  return {
    id: "3f9a12c0-5b1e-4c7a-9d2e-000000000001",
    act_code: "3F9A12C0",
    store_id: 7,
    from_storage_id: 34,
    to_storage_id: 54,
    created_by: "u1",
    source: "home_store",
    client_submission_id: "11111111-1111-4111-8111-111111111111",
    status: "posting",
    dry_run: false,
    moving_date: "2026-12-03 18:42:00",
    poster_moving_id: null,
    lines: [
      { product_id: 833, ingredient_id: 1884, name: "Багет класичний", unit: "шт", category: "Крафтовий хліб", num: 8, left_before: 6, over_stock: true },
      { product_id: 840, ingredient_id: 1890, name: "Пиріжок з вишнею", unit: "шт", category: "Пиріжечки", num: 5, left_before: 14, over_stock: false },
    ],
    total_qty: 13,
    over_stock_count: 1,
    photo_path: "7/2026-12-03/x.jpg",
    photo_mime: "image/jpeg",
    photo_deleted_at: null,
    tg_message_id: null,
    tg_notified_at: null,
    tg_attempts: 0,
    attempts: 1,
    last_error: null,
    created_at: "2026-12-03T16:42:10.000Z",
    posted_at: null,
    ...over,
  };
}

function deps(over: Partial<WriteoffDeps> = {}) {
  const updates: Array<Record<string, unknown>> = [];
  const poster = {
    createMoving: vi.fn().mockResolvedValue(189512),
    listMoves: vi.fn().mockResolvedValue([]),
    // Read-back (chain check 5): by default Poster holds exactly act().
    getMove: vi.fn().mockResolvedValue({
      date: "2026-12-03 18:42:00",
      deleted: false,
      from_storage: 34,
      to_storage: 54,
      lines: [
        { product_id: 833, num: 8, type: 2 },
        { product_id: 840, num: 5, type: 2 },
      ],
    }),
  };
  const telegram = { send: vi.fn().mockResolvedValue(555) };
  const d: WriteoffDeps = {
    repo: { update: vi.fn(async (_id, patch) => { updates.push(patch); }) },
    photos: { download: vi.fn().mockResolvedValue(JPEG) },
    poster,
    telegram,
    buildCaption: () => "caption",
    dryRun: false,
    linkFor: (id) => `https://app.example/api/r/writeoff/${id}`,
    storeName: "Центральний",
    now: () => new Date("2026-12-03T16:42:30.000Z"),
    ...over,
  };
  return { d, updates, poster, telegram };
}

describe("helpers", () => {
  it("act code is the first 8 hex chars upper-cased", () => {
    expect(actCodeFor("3f9a12c0-5b1e-4c7a-9d2e-000000000001")).toBe("3F9A12C0");
  });

  it("moving date is Kyiv wall time with zero seconds (winter +02:00)", () => {
    expect(kyivMovingDate(new Date("2026-12-03T16:42:59.000Z"))).toBe("2026-12-03 18:42:00");
  });

  it("moving date never prints 24:xx at midnight", () => {
    expect(kyivMovingDate(new Date("2026-12-03T22:05:00.000Z"))).toBe("2026-12-04 00:05:00");
  });

  it("Kyiv day start in winter and summer", () => {
    expect(kyivDayStart(new Date("2026-12-03T16:00:00Z")).toISOString()).toBe("2026-12-02T22:00:00.000Z");
    expect(kyivDayStart(new Date("2026-07-10T10:00:00Z")).toISOString()).toBe("2026-07-09T21:00:00.000Z");
    // 00:30 Kyiv on Dec 4 belongs to Dec 4
    expect(kyivDayStart(new Date("2026-12-03T22:30:00Z")).toISOString()).toBe("2026-12-03T22:00:00.000Z");
  });

  it("photo path is store/day/act.ext", () => {
    expect(photoPathFor(7, "2026-12-03 18:42:00", "abc", "image/webp")).toBe("7/2026-12-03/abc.webp");
  });

  it("sniffs JPEG, PNG, WebP and rejects anything else", () => {
    expect(sniffImage(JPEG)?.mime).toBe("image/jpeg");
    expect(sniffImage(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))?.mime).toBe("image/png");
    const webp = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
    expect(sniffImage(webp)?.mime).toBe("image/webp");
    expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(sniffImage(new Uint8Array([]))).toBeNull();
  });

  it("computes left_before / over_stock and merges duplicate products", () => {
    const catalog = new Map([
      [833, { product_id: 833, ingredient_id: 1884, name: "Багет", unit: "шт", category_name: "Хліб" }],
    ]);
    const res = computeLines(
      [{ product_id: 833, num: 4 }, { product_id: 833, num: 3 }],
      catalog,
      new Map([[1884, 6]]),
    );
    expect(res).toEqual({
      lines: [expect.objectContaining({ product_id: 833, num: 7, left_before: 6, over_stock: true })],
    });
  });

  it("unknown leftovers never flag over-stock; product outside catalog is refused", () => {
    const catalog = new Map([
      [833, { product_id: 833, ingredient_id: 1884, name: "Багет", unit: "шт", category_name: "Хліб" }],
    ]);
    const ok = computeLines([{ product_id: 833, num: 50 }], catalog, null);
    expect(ok).toEqual({ lines: [expect.objectContaining({ left_before: null, over_stock: false })] });
    expect(computeLines([{ product_id: 999, num: 1 }], catalog, null)).toEqual({ error: "product_not_allowed" });
  });

  it("moving body: Poster's field names, type 1 (write-side товар/тех.карта), product ids, our date and the comment", () => {
    const comment = buildMovingComment("Центральний", "3F9A12C0", "https://h/api/r/writeoff/x");
    expect(comment).toBe("Списання хлібу · Центральний · акт 3F9A12C0 · фото: https://h/api/r/writeoff/x");
    const body = movingBody(act(), comment);
    expect(body).toMatchObject({
      "moving[date]": "2026-12-03 18:42:00",
      "moving[from_storage]": "34",
      "moving[to_storage]": "54",
      "moving[comment]": comment,
      "ingredient[0][id]": "833",
      "ingredient[0][type]": "1",
      "ingredient[0][num]": "8",
      "ingredient[1][id]": "840",
      "ingredient[1][type]": "1",
      "ingredient[1][num]": "5",
    });
    // Rejected by Poster on 2026-12-04 ("from_storage is empty") — must never come back.
    expect(body).not.toHaveProperty("moving[from_storage_id]");
    expect(body).not.toHaveProperty("moving[to_storage_id]");
    expect(buildMovingComment("X", "AB", null)).toBe("Списання хлібу · X · акт AB");
  });
});

describe("findExistingMoving (retry after an unknown or failed create)", () => {
  const exact = { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] };

  it("narrows by storages + day, then getMove decides on minute and lines", async () => {
    const poster = {
      createMoving: vi.fn(),
      listMoves: vi.fn().mockResolvedValue([
        { moving_id: 1, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false },
        { moving_id: 2, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false },
        { moving_id: 4, date: "2026-12-03 19:42:00", from_storage: 35, to_storage: 54, deleted: false },
        { moving_id: 5, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: true },
        { moving_id: 6, date: "2026-12-01 19:42:00", from_storage: 34, to_storage: 54, deleted: false },
      ]),
      getMove: vi.fn(async (id: number) =>
        id === 1 ? { ...exact, lines: [{ product_id: 833, num: 8, type: 2 }] } : exact,
      ),
    };
    expect(await findExistingMoving(act(), poster)).toBe(2);
    expect(poster.getMove.mock.calls.map((c) => c[0])).toEqual([1, 2]); // 4 other storage, 5 deleted, 6 other day
  });

  it("getMoves shows the time +1 h (account timezone): still found via getMove's minute", async () => {
    const poster = {
      createMoving: vi.fn(),
      listMoves: vi.fn().mockResolvedValue([{ moving_id: 9, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false }]),
      getMove: vi.fn().mockResolvedValue(exact),
    };
    expect(await findExistingMoving(act(), poster)).toBe(9);
  });

  it("same route, other minute (another write-off that day) → not ours", async () => {
    const poster = {
      createMoving: vi.fn(),
      listMoves: vi.fn().mockResolvedValue([{ moving_id: 9, date: "2026-12-03 12:10:00", from_storage: 34, to_storage: 54, deleted: false }]),
      getMove: vi.fn().mockResolvedValue({ ...exact, date: "2026-12-03 12:10:00" }),
    };
    expect(await findExistingMoving(act(), poster)).toBeNull();
  });

  it("returns null when nothing matches", async () => {
    const poster = { createMoving: vi.fn(), listMoves: vi.fn().mockResolvedValue([]), getMove: vi.fn() };
    expect(await findExistingMoving(act(), poster)).toBeNull();
  });
});

describe("processAct", () => {
  it("first post: creates exactly one moving, marks posted, sends Telegram", async () => {
    const { d, updates, poster, telegram } = deps();
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toEqual({ status: "posted", moving_id: 189512, dry_run: false, telegram: "sent", verified: true });
    expect(poster.createMoving).toHaveBeenCalledTimes(1);
    expect(poster.getMove).toHaveBeenCalledWith(189512);
    expect(poster.listMoves).not.toHaveBeenCalled();
    expect(poster.createMoving.mock.calls[0][0]["moving[comment]"]).toContain("акт 3F9A12C0");
    expect(updates[0]).toMatchObject({ status: "posted", poster_moving_id: 189512, last_error: null });
    expect(telegram.send).toHaveBeenCalledWith(JPEG, "image/jpeg", "caption");
    expect(updates[1]).toMatchObject({ tg_message_id: 555, tg_attempts: 1 });
  });

  it("DRY RUN: Poster is never called, act is posted with dry_run=true", async () => {
    const { d, updates, poster } = deps({ dryRun: true, telegram: null });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toEqual({ status: "posted", moving_id: null, dry_run: true, telegram: "skipped", verified: null });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(poster.getMove).not.toHaveBeenCalled();
    expect(poster.listMoves).not.toHaveBeenCalled();
    expect(updates[0]).toMatchObject({ status: "posted", dry_run: true, poster_moving_id: null });
  });

  it("DRY RUN retry of an uncertain act still never touches Poster", async () => {
    const { d, poster } = deps({ dryRun: true, telegram: null });
    await processAct(act({ status: "posting" }), "uncertain", d);
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(poster.listMoves).not.toHaveBeenCalled();
  });

  it("Poster rejection → failed (safe to retry), no Telegram", async () => {
    const { d, updates, telegram } = deps();
    (d.poster.createMoving as ReturnType<typeof vi.fn>).mockRejectedValue(new PosterApiError("poster_rejected"));
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "failed", error: "poster_rejected" });
    expect(updates).toEqual([{ status: "failed", last_error: "poster_rejected" }]);
    expect(telegram.send).not.toHaveBeenCalled();
  });

  it.each(["poster_unavailable", "poster_http_error", "poster_invalid_response"])(
    "%s → uncertain (moving may exist)",
    async (code) => {
      const { d, updates } = deps();
      (d.poster.createMoving as ReturnType<typeof vi.fn>).mockRejectedValue(new PosterApiError(code));
      const res = await processAct(act(), "new", d, JPEG);
      expect(res).toMatchObject({ status: "uncertain", error: "poster_uncertain" });
      expect(updates).toEqual([{ status: "uncertain", last_error: "poster_uncertain" }]);
    },
  );

  it("unknown thrown error is treated as uncertain, never as failed", async () => {
    const { d } = deps();
    (d.poster.createMoving as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("boom"));
    expect((await processAct(act(), "new", d, JPEG)).status).toBe("uncertain");
  });

  it("retry of uncertain: found in Poster → adopt id, NO second create", async () => {
    const { d, poster, updates } = deps();
    poster.listMoves.mockResolvedValue([{ moving_id: 777, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false }]);
    const res = await processAct(act(), "uncertain", d);
    expect(res).toMatchObject({ status: "posted", moving_id: 777 });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(updates[0]).toMatchObject({ status: "posted", poster_moving_id: 777 });
  });

  it("retry of uncertain: not found → create once", async () => {
    const { d, poster } = deps();
    const res = await processAct(act(), "uncertain", d);
    expect(poster.listMoves).toHaveBeenCalledWith("2026-12-03");
    expect(poster.createMoving).toHaveBeenCalledTimes(1);
    expect(res.status).toBe("posted");
  });

  it("retry of uncertain: lookup fails → stays uncertain, NO create", async () => {
    const { d, poster, updates } = deps();
    poster.listMoves.mockRejectedValue(new PosterApiError("poster_unavailable"));
    const res = await processAct(act(), "uncertain", d);
    expect(res).toMatchObject({ status: "uncertain", error: "check_failed" });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(updates).toEqual([{ status: "uncertain", last_error: "check_failed" }]);
  });

  it("retry of failed: reads the route first (as for the nightly movings); nothing there → create once", async () => {
    const { d, poster } = deps();
    await processAct(act(), "failed", d);
    expect(poster.listMoves).toHaveBeenCalledWith("2026-12-03");
    expect(poster.createMoving).toHaveBeenCalledTimes(1);
  });

  it("retry of failed: the moving exists after all → adopt it, NO second create", async () => {
    const { d, poster } = deps();
    poster.listMoves.mockResolvedValue([{ moving_id: 778, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false }]);
    const res = await processAct(act(), "failed", d);
    expect(res).toMatchObject({ status: "posted", moving_id: 778, verified: true });
    expect(poster.createMoving).not.toHaveBeenCalled();
  });

  it("Poster success:0 / no id on create → uncertain, never posted without a moving", async () => {
    const { d, poster, updates, telegram } = deps();
    poster.createMoving.mockResolvedValue(null);
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "uncertain", error: "poster_uncertain", moving_id: null });
    expect(updates).toEqual([{ status: "uncertain", last_error: "poster_uncertain" }]);
    expect(poster.getMove).not.toHaveBeenCalled();
    expect(telegram.send).not.toHaveBeenCalled();
  });

  it("Telegram failure never fails the act; attempt is counted", async () => {
    const { d, updates, telegram } = deps();
    telegram.send.mockRejectedValue(new Error("telegram_http_400"));
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", telegram: "failed" });
    expect(updates.at(-1)).toEqual({ tg_attempts: 1 });
  });

  it("Telegram downloads the stored photo when bytes were not passed (retry)", async () => {
    const { d, telegram } = deps();
    await processAct(act(), "failed", d);
    expect(d.photos.download).toHaveBeenCalledWith("7/2026-12-03/x.jpg");
    expect(telegram.send).toHaveBeenCalled();
  });
});

describe("processAct — read-back of the created moving (chain check 5)", () => {
  it("getMove type 1 (товар) and 2 (тех-карта) both count as products", async () => {
    const { d } = deps();
    d.poster.getMove = vi.fn(async () => ({
      date: "2026-12-03 18:42:00",
      deleted: false,
      from_storage: 34,
      to_storage: 54,
      lines: [{ product_id: 833, num: 8, type: 1 }, { product_id: 840, num: 5, type: 2 }],
    }));
    const r = await processAct(act(), "new", d);
    expect(r.verified).toBe(true);
  });

  it.each([
    ["different quantity", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 4, type: 2 }] }],
    ["missing line", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }] }],
    ["extra product", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }, { product_id: 1, num: 1, type: 2 }] }],
    ["wrong source storage", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 35, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] }],
    ["wrong target storage", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 55, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] }],
    ["moving deleted in Poster", { date: "2026-12-03 18:42:00", deleted: true, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] }],
    ["other minute", { date: "2026-12-03 18:43:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] }],
    ["line is an ingredient, not a product", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 10 }, { product_id: 840, num: 5, type: 2 }] }],
  ])("%s → posted but readback_mismatch, verified=false, Telegram still sent", async (_name, move) => {
    const { d, updates, poster, telegram } = deps();
    poster.getMove.mockResolvedValue(move);
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", moving_id: 189512, verified: false });
    expect(updates[0]).toMatchObject({ status: "posted", poster_moving_id: 189512, last_error: "readback_mismatch" });
    expect(poster.createMoving).toHaveBeenCalledTimes(1); // never a second moving
    expect(telegram.send).toHaveBeenCalledTimes(1);
  });

  it("read-back throws → posted, readback_unavailable, verified=null", async () => {
    const { d, updates, poster } = deps();
    poster.getMove.mockRejectedValue(new PosterApiError("poster_unavailable"));
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", verified: null });
    expect(updates[0]).toMatchObject({ status: "posted", last_error: "readback_unavailable" });
  });

  it("read-back returns nothing → readback_unavailable", async () => {
    const { d, updates, poster } = deps();
    poster.getMove.mockResolvedValue(null);
    await processAct(act(), "new", d, JPEG);
    expect(updates[0]).toMatchObject({ last_error: "readback_unavailable" });
  });

  it("adopted moving of an uncertain act is read back too", async () => {
    const { d, poster } = deps();
    poster.listMoves.mockResolvedValue([{ moving_id: 777, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false }]);
    const res = await processAct(act(), "uncertain", d);
    expect(poster.getMove).toHaveBeenCalledWith(777);
    expect(res).toMatchObject({ status: "posted", moving_id: 777, verified: true });
  });
});

describe("Telegram caption", () => {
  const base = {
    storeName: "Центральний <b>",
    createdAt: new Date("2026-12-03T16:42:00Z"),
    lines: act().lines,
    totalQty: 13,
    movingId: 189512,
    actCode: "3F9A12C0",
    link: "https://h/api/r/writeoff/x",
    dryRun: false,
  };

  it("escapes HTML, groups by category, flags over-stock, has total, moving and link", () => {
    const c = buildWriteoffCaption(base);
    expect(c).toContain("Центральний &lt;b&gt;");
    expect(c).toContain("<b>Крафтовий хліб</b>");
    expect(c).toContain("• Багет класичний — 8 шт ⚠️ залишок 6");
    expect(c).toContain("• Пиріжок з вишнею — 5 шт");
    expect(c).toContain("<b>Разом: 13 шт</b>");
    expect(c).toContain("Poster: переміщення #189512");
    expect(c).toContain('<a href="https://h/api/r/writeoff/x">фото</a>');
    expect(c).not.toContain("СУХИЙ ПРОГІН");
  });

  it("dry run is clearly marked", () => {
    expect(buildWriteoffCaption({ ...base, dryRun: true, movingId: null })).toContain("СУХИЙ ПРОГІН");
  });

  it("stays under Telegram's caption limit with many lines", () => {
    const lines = Array.from({ length: 120 }, (_, i) => ({ name: `Позиція номер ${i} з довгою назвою`, num: 1, category: "Х" }));
    const c = buildWriteoffCaption({ ...base, lines });
    expect(c.replace(/<[^>]+>/g, "").length).toBeLessThanOrEqual(TELEGRAM_CAPTION_LIMIT);
    expect(c).toContain("<b>Разом: 13 шт</b>");
    expect(c).toMatch(/… ще \d+ рядк\./);
  });
});
