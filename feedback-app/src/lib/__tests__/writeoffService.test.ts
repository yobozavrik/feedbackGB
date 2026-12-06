import { describe, expect, it, vi } from "vitest";
import { PosterApiError } from "@/lib/poster";
import {
  actCodeFor,
  AUTHOR_LOOKUP_TIMEOUT_MS,
  buildMovingComment,
  computeLines,
  findExistingMoving,
  kyivDayStart,
  kyivMovingDate,
  movingBody,
  photoPathFor,
  processAct,
  readRoute,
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

interface FakeMove {
  moving_id: number;
  date: string;
  deleted: boolean;
  from_storage: number;
  to_storage: number;
  lines: Array<{ product_id: number; num: number; type: number }>;
  comment?: string;
}

/** act() exactly as Poster would hold it. */
function exactMove(moving_id: number, over: Partial<FakeMove> = {}): FakeMove {
  return {
    moving_id,
    date: "2026-12-03 18:42:00",
    deleted: false,
    from_storage: 34,
    to_storage: 54,
    lines: [
      { product_id: 833, num: 8, type: 2 },
      { product_id: 840, num: 5, type: 2 },
    ],
    comment: "Списання хлібу · Центральний · акт 3F9A12C0",
    ...over,
  };
}

/** getMoves shows the time +1 h (account timezone), as seen live. */
function plusHour(date: string): string {
  const t = new Date(Date.parse(date.replace(" ", "T") + "Z") + 3_600_000).toISOString();
  return `${t.slice(0, 10)} ${t.slice(11, 19)}`;
}

/** Poster with state: createMoving adds a moving that getMoves/getMove then show. */
function fakePoster(initial: FakeMove[] = []) {
  const moves = [...initial];
  let nextId = 189512;
  return {
    moves,
    createMoving: vi.fn(async (body: Record<string, string>): Promise<number | null> => {
      const id = nextId++;
      const lines: FakeMove["lines"] = [];
      for (let i = 0; body[`ingredient[${i}][id]`]; i++) {
        lines.push({ product_id: Number(body[`ingredient[${i}][id]`]), num: Number(body[`ingredient[${i}][num]`]), type: 2 });
      }
      moves.push({
        moving_id: id,
        date: body["moving[date]"],
        deleted: false,
        from_storage: Number(body["moving[from_storage]"]),
        to_storage: Number(body["moving[to_storage]"]),
        lines,
        comment: body["moving[comment]"],
      });
      return id;
    }),
    listMoves: vi.fn(async (_day: string) =>
      moves.map((m) => ({ moving_id: m.moving_id, date: plusHour(m.date), from_storage: m.from_storage, to_storage: m.to_storage, deleted: false, comment: m.comment })),
    ),
    getMove: vi.fn(async (id: number) => {
      const m = moves.find((x) => x.moving_id === id);
      return m ? { moving_id: m.moving_id, date: m.date, deleted: m.deleted, from_storage: m.from_storage, to_storage: m.to_storage, lines: m.lines } : null;
    }),
  };
}

function deps(over: Partial<WriteoffDeps> = {}, initial: FakeMove[] = []) {
  const updates: Array<Record<string, unknown>> = [];
  let stored: ActRow = act();
  const poster = fakePoster(initial);
  const telegram = { send: vi.fn().mockResolvedValue(555) };
  const repo = {
    update: vi.fn(async (_id: string, patch: Partial<ActRow>) => {
      updates.push(patch);
      stored = { ...stored, ...patch };
    }),
    read: vi.fn(async (_id: string): Promise<ActRow | null> => stored),
    movingTakenBy: vi.fn(async (_m: number, _e: string): Promise<string | null> => null),
  };
  const d: WriteoffDeps = {
    repo,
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
  return { d, updates, poster, telegram, repo };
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

  it("comment names the act's author (the moving is made with the owner's token)", () => {
    expect(buildMovingComment("Кварц", "3F9A12C0", "https://h/x", "Олена Петренко")).toBe(
      "Списання хлібу · Кварц · акт 3F9A12C0 · автор: Олена Петренко · фото: https://h/x",
    );
    // A «·» or line break in a name must not break the field layout; empty name = no field.
    expect(buildMovingComment("X", "AB", null, " Іра · Бо\nндар ")).toBe("Списання хлібу · X · акт AB · автор: Іра Бо ндар");
    expect(buildMovingComment("X", "AB", null, "   ")).toBe("Списання хлібу · X · акт AB");
  });
});

describe("findExistingMoving (retry after an unknown or failed create)", () => {
  const exact = { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] };

  it("narrows by storages + day, then getMove decides on minute and lines", async () => {
    const poster = {
      createMoving: vi.fn(),
      listMoves: vi.fn().mockResolvedValue([
        { moving_id: 1, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false, comment: "акт 3F9A12C0" },
        { moving_id: 2, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false, comment: "акт 3F9A12C0" },
        { moving_id: 4, date: "2026-12-03 19:42:00", from_storage: 35, to_storage: 54, deleted: false },
        { moving_id: 5, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: true },
        { moving_id: 6, date: "2026-12-01 19:42:00", from_storage: 34, to_storage: 54, deleted: false },
      ]),
      getMove: vi.fn(async (id: number) =>
        id === 1 ? { ...exact, moving_id: 1, lines: [{ product_id: 833, num: 8, type: 2 }] } : { ...exact, moving_id: id },
      ),
    };
    expect(await findExistingMoving(act(), poster)).toBe(2);
    expect(poster.getMove.mock.calls.map((c) => c[0])).toEqual([1, 2]); // 4 other storage, 5 deleted, 6 other day
  });

  it("getMoves shows the time +1 h (account timezone): still found via getMove's minute", async () => {
    const poster = {
      createMoving: vi.fn(),
      listMoves: vi.fn().mockResolvedValue([{ moving_id: 9, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false, comment: "Списання хлібу · Центральний · акт 3F9A12C0" }]),
      getMove: vi.fn().mockResolvedValue({ ...exact, moving_id: 9 }),
    };
    expect(await findExistingMoving(act(), poster)).toBe(9);
  });

  it("identical content but no / another act code in the comment → not ours (made by hand or another act)", async () => {
    for (const comment of ["", "Списання хлібу · Центральний · акт 0A1B2C3D"]) {
      const poster = {
        createMoving: vi.fn(),
        listMoves: vi.fn().mockResolvedValue([{ moving_id: 9, date: "2026-12-03 19:42:00", from_storage: 34, to_storage: 54, deleted: false, comment }]),
        getMove: vi.fn().mockResolvedValue({ ...exact, moving_id: 9 }),
      };
      expect(await findExistingMoving(act(), poster)).toBeNull();
    }
  });

  it("same route, other minute (another write-off that day) → not ours", async () => {
    const poster = {
      createMoving: vi.fn(),
      listMoves: vi.fn().mockResolvedValue([{ moving_id: 9, date: "2026-12-03 12:10:00", from_storage: 34, to_storage: 54, deleted: false }]),
      getMove: vi.fn().mockResolvedValue({ ...exact, moving_id: 9, date: "2026-12-03 12:10:00" }),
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
    expect(res).toEqual({ status: "posted", moving_id: 189512, dry_run: false, telegram: "sent", verified: true, acceptance: null });
    expect(poster.createMoving).toHaveBeenCalledTimes(1);
    expect(poster.getMove).toHaveBeenCalledWith(189512);
    // Route read before the POST and again for acceptance.
    expect(poster.listMoves).toHaveBeenCalledTimes(2);
    expect(poster.listMoves.mock.invocationCallOrder[0]).toBeLessThan(poster.createMoving.mock.invocationCallOrder[0]);
    expect(poster.createMoving.mock.calls[0][0]["moving[comment]"]).toContain("акт 3F9A12C0");
    expect(updates[0]).toMatchObject({ status: "posted", poster_moving_id: 189512, last_error: null });
    expect(telegram.send).toHaveBeenCalledWith(JPEG, "image/jpeg", "caption");
    expect(updates[1]).toMatchObject({ tg_message_id: 555, tg_attempts: 1 });
  });

  it("comment carries the author looked up by created_by; act code stays recognisable", async () => {
    const authorName = vi.fn(async (_uid: string) => "Олена Петренко");
    const { d, poster } = deps({ authorName });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res.status).toBe("posted");
    expect(authorName).toHaveBeenCalledWith(act().created_by);
    const comment = poster.createMoving.mock.calls[0][0]["moving[comment]"];
    expect(comment).toContain("акт 3F9A12C0 · автор: Олена Петренко · фото:");
  });

  it("an author lookup failure never blocks the write-off", async () => {
    const { d, poster } = deps({ authorName: vi.fn().mockRejectedValue(new Error("db down")) });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res.status).toBe("posted");
    expect(poster.createMoving).toHaveBeenCalledTimes(1);
    expect(poster.createMoving.mock.calls[0][0]["moving[comment]"]).not.toContain("автор");
  });

  it("DRY RUN: Poster is never called, act is posted with dry_run=true", async () => {
    const { d, updates, poster } = deps({ dryRun: true, telegram: null });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toEqual({ status: "posted", moving_id: null, dry_run: true, telegram: "skipped", verified: null, acceptance: null });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(poster.getMove).not.toHaveBeenCalled();
    expect(poster.listMoves).not.toHaveBeenCalled();
    expect(updates[0]).toMatchObject({ status: "posted", dry_run: true, poster_moving_id: null });
  });

  it("DRY RUN retry of an uncertain act: never touches Poster AND never papers it over with «posted (dry)»", async () => {
    const { d, poster, updates } = deps({ dryRun: true, telegram: null });
    const res = await processAct(act({ status: "posting", last_error: "poster_uncertain" }), "uncertain", d);
    expect(res).toMatchObject({ status: "uncertain", error: "dry_run_blocked" });
    expect(updates).toEqual([{ status: "uncertain" }]);
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(poster.listMoves).not.toHaveBeenCalled();
  });

  it("DRY RUN retry after a photo upload failure (Poster never attempted) → posted dry", async () => {
    const { d, poster } = deps({ dryRun: true, telegram: null });
    const res = await processAct(act({ last_error: "photo_upload_failed" }), "failed", d);
    expect(res).toMatchObject({ status: "posted", dry_run: true });
    expect(poster.listMoves).not.toHaveBeenCalled();
  });

  it("Poster rejection → failed (safe to retry), no Telegram", async () => {
    const { d, updates, telegram } = deps();
    (d.poster.createMoving as ReturnType<typeof vi.fn>).mockRejectedValue(new PosterApiError("poster_rejected"));
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "failed", error: "poster_rejected" });
    expect(d.poster.listMoves).toHaveBeenCalledTimes(2); // before the POST and after the failure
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
    const { d, poster, updates } = deps({}, [exactMove(777)]);
    const res = await processAct(act(), "uncertain", d);
    expect(res).toMatchObject({ status: "posted", moving_id: 777, verified: true });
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

  it("retry of failed: lookup fails → stays failed, NO create", async () => {
    const { d, poster, updates } = deps();
    poster.listMoves.mockRejectedValue(new PosterApiError("poster_unavailable"));
    const res = await processAct(act(), "failed", d);
    expect(res).toMatchObject({ status: "failed", error: "check_failed" });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(updates).toEqual([{ status: "failed", last_error: "check_failed" }]);
  });

  it("retry of failed: the moving exists after all → adopt it, NO second create", async () => {
    const { d, poster } = deps({}, [exactMove(778)]);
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
    expect(poster.getMove).not.toHaveBeenCalled(); // the route stayed empty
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

  it.each([
    ["different quantity", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 4, type: 2 }] }],
    ["missing line", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }] }],
    ["extra product", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }, { product_id: 1, num: 1, type: 2 }] }],
    ["wrong source storage", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 35, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] }],
    ["wrong target storage", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 55, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] }],
    ["moving deleted in Poster", { date: "2026-12-03 18:42:00", deleted: true, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] }],
    ["other minute", { date: "2026-12-03 18:43:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 2 }, { product_id: 840, num: 5, type: 2 }] }],
    ["read side type 1 (only 2 — производимая тех-карта — is accepted)", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 1 }, { product_id: 840, num: 5, type: 2 }] }],
    ["line is an ingredient, not a product", { date: "2026-12-03 18:42:00", deleted: false, from_storage: 34, to_storage: 54, lines: [{ product_id: 833, num: 8, type: 10 }, { product_id: 840, num: 5, type: 2 }] }],
  ])("%s → posted but readback_mismatch, verified=false, Telegram still sent", async (_name, move) => {
    const { d, updates, poster, telegram } = deps();
    poster.getMove.mockResolvedValue({ moving_id: 189512, ...move });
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

  it("getMove answers for another moving id → readback_mismatch", async () => {
    const { d, updates, poster } = deps();
    poster.getMove.mockResolvedValue({ ...exactMove(1) });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", verified: false });
    expect(updates[0]).toMatchObject({ last_error: "readback_mismatch" });
  });

  it("adopted moving of an uncertain act is read back too", async () => {
    const { d, poster } = deps({}, [exactMove(777)]);
    const res = await processAct(act(), "uncertain", d);
    expect(poster.getMove).toHaveBeenCalledWith(777);
    expect(res).toMatchObject({ status: "posted", moving_id: 777, verified: true });
  });
});

describe("readRoute — the act's route that day", () => {
  it("23:xx acts show with next-day strings in getMoves; deleted and other routes are skipped", async () => {
    const poster = fakePoster([
      exactMove(1, { date: "2026-12-03 23:30:00" }), // getMoves shows 2026-12-04 00:30
      exactMove(2, { from_storage: 35 }),
      exactMove(3, { deleted: true }),
      exactMove(4, { date: "2026-12-02 18:42:00" }),
    ]);
    const route = await readRoute(act(), poster);
    expect(route.map((m) => m.moving_id)).toEqual([1]);
    expect(route[0]).toMatchObject({ date: "2026-12-03 23:30:00", qty: 13, act_code: "3F9A12C0", exact: false });
  });

  it("moving made by hand in Poster: no act code, counted in pieces", async () => {
    const poster = fakePoster([exactMove(5, { comment: "", lines: [{ product_id: 1, num: 3, type: 2 }] })]);
    expect(await readRoute(act(), poster)).toEqual([{ moving_id: 5, date: "2026-12-03 18:42:00", qty: 3, act_code: null, exact: false }]);
  });

  it("moving Poster no longer knows (getMove → null after deletion) is skipped", async () => {
    const poster = fakePoster([exactMove(6)]);
    poster.getMove.mockResolvedValue(null);
    expect(await readRoute(act(), poster)).toEqual([]);
  });

  it("more than 20 movings on the route → throws (stop, never guess)", async () => {
    const poster = fakePoster(Array.from({ length: 21 }, (_, i) => exactMove(100 + i)));
    await expect(readRoute(act(), poster)).rejects.toThrow("route_too_many_moves");
  });
});

describe("processAct — route checks before and after the POST", () => {
  it("BEFORE: route already has a moving made by hand → stop route_conflict, NO create", async () => {
    const { d, poster, updates, telegram } = deps({}, [exactMove(900, { comment: "", lines: [{ product_id: 833, num: 2, type: 2 }] })]);
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "uncertain", error: "route_conflict" });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(updates).toEqual([{ status: "uncertain", last_error: "route_conflict" }]);
    expect(telegram.send).not.toHaveBeenCalled();
  });

  it("BEFORE: admin confirmed a second write-off (allowForeign) → one create, foreign moving tolerated after", async () => {
    const { d, poster } = deps({}, [exactMove(900, { comment: "", lines: [{ product_id: 833, num: 2, type: 2 }] })]);
    const res = await processAct(act(), "new", d, JPEG, { allowForeign: true });
    expect(res).toMatchObject({ status: "posted", moving_id: 189512, verified: true });
    expect(poster.createMoving).toHaveBeenCalledTimes(1);
  });

  it("BEFORE: two identical movings already on the route → stop, NO create, NO adopt", async () => {
    const { d, poster, updates } = deps({}, [exactMove(701), exactMove(702)]);
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "uncertain", error: "route_conflict" });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(updates).toEqual([{ status: "uncertain", last_error: "route_conflict" }]);
  });

  it("RETRY: identical moving made by hand (no act code) is NOT adopted and blocks the POST", async () => {
    const { d, poster } = deps({}, [exactMove(710, { comment: "" })]);
    const res = await processAct(act(), "uncertain", d);
    expect(res).toMatchObject({ status: "uncertain", error: "route_conflict" });
    expect(poster.createMoving).not.toHaveBeenCalled();
  });

  it("RETRY of an admin-confirmed second write-off: our moving is adopted despite the earlier one, flagged route_not_unique", async () => {
    const { d, poster, updates } = deps({}, [exactMove(900, { comment: "", lines: [{ product_id: 833, num: 2, type: 2 }] }), exactMove(711)]);
    const res = await processAct(act(), "uncertain", d);
    expect(res).toMatchObject({ status: "posted", moving_id: 711, verified: false, acceptance: "route_not_unique" });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(updates[0]).toMatchObject({ status: "posted", poster_moving_id: 711 });
  });

  it("AFTER: the created moving lost our act code in the comment → not accepted (route_not_unique)", async () => {
    const { d, poster, updates } = deps();
    poster.createMoving.mockImplementationOnce(async () => {
      poster.moves.push(exactMove(189512, { comment: "" }));
      return 189512;
    });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", verified: false });
    expect(updates[0]).toMatchObject({ last_error: "route_not_unique" });
  });

  it("BEFORE: identical moving already belongs to another act → stop, never adopt it twice", async () => {
    const { d, poster, repo } = deps({}, [exactMove(703)]);
    repo.movingTakenBy.mockResolvedValue("other-act");
    const res = await processAct(act(), "uncertain", d);
    expect(res).toMatchObject({ status: "uncertain", error: "route_conflict" });
    expect(poster.createMoving).not.toHaveBeenCalled();
  });

  it("AFTER FAILURE: no id from Poster, but the moving appeared → adopt it, verified", async () => {
    const { d, poster } = deps();
    poster.createMoving.mockImplementationOnce(async () => {
      poster.moves.push(exactMove(704));
      return null;
    });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", moving_id: 704, verified: true });
    expect(poster.createMoving).toHaveBeenCalledTimes(1);
  });

  it("AFTER FAILURE: the re-read itself fails → uncertain, operator", async () => {
    const { d, poster } = deps();
    poster.createMoving.mockRejectedValue(new PosterApiError("poster_unavailable"));
    poster.listMoves.mockResolvedValueOnce([]).mockRejectedValueOnce(new PosterApiError("poster_unavailable"));
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "uncertain", error: "poster_uncertain" });
  });

  it("AFTER: a second identical moving appeared (double write) → posted but route_not_unique, verified=false", async () => {
    const { d, poster, updates } = deps();
    poster.createMoving.mockImplementationOnce(async () => {
      poster.moves.push(exactMove(189512), exactMove(189513));
      return 189512;
    });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", moving_id: 189512, verified: false, acceptance: "route_not_unique" });
    expect(updates[0]).toMatchObject({ last_error: "route_not_unique" });
  });

  it("AFTER: a moving made by hand appeared meanwhile → route_not_unique", async () => {
    const { d, poster, updates } = deps();
    poster.createMoving.mockImplementationOnce(async () => {
      poster.moves.push(exactMove(189512), exactMove(905, { comment: "", lines: [{ product_id: 1, num: 1, type: 2 }] }));
      return 189512;
    });
    await processAct(act(), "new", d, JPEG);
    expect(updates[0]).toMatchObject({ last_error: "route_not_unique" });
  });

  it("RECEIPT: the stored row does not say posted with our moving → verified=false", async () => {
    const { d, repo } = deps();
    vi.spyOn(console, "error").mockImplementation(() => {});
    repo.read.mockResolvedValue(act({ status: "uncertain" }));
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", moving_id: 189512, verified: false, acceptance: "receipt_mismatch" });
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

// ---------------------------------------------------------------------------
// 20 failure scenarios around the author in the Poster comment (2026-12-06).
// Each test pins today's behaviour (see
// docs/BREAD_WRITEOFF_AUTHOR_FAILURES_2026-12-06.md). Scenario 20 (display_label)
// lives in writeoffRuntime.test.ts.
describe("failure scenarios — author in the moving comment", () => {
  const commentOf = (poster: ReturnType<typeof fakePoster>, call = 0) =>
    poster.createMoving.mock.calls[call][0]["moving[comment]"] as string;

  it("S01 users read fails (DB down) → write-off goes on, comment without author", async () => {
    const { d, poster } = deps({ authorName: vi.fn().mockRejectedValue(new Error("db down")) });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", acceptance: null });
    expect(commentOf(poster)).toBe("Списання хлібу · Центральний · акт 3F9A12C0 · фото: https://app.example/api/r/writeoff/3f9a12c0-5b1e-4c7a-9d2e-000000000001");
  });

  it("S02 author not found (user deleted) → no author field, act still ours", async () => {
    const { d, poster } = deps({ authorName: vi.fn().mockResolvedValue(null) });
    expect((await processAct(act(), "new", d, JPEG)).status).toBe("posted");
    expect(commentOf(poster)).not.toContain("автор");
  });

  it("S03 users read hangs → after 3 s the moving goes without the author", async () => {
    vi.useFakeTimers();
    try {
      const { d, poster } = deps({ authorName: () => new Promise<string | null>(() => {}) });
      const run = processAct(act(), "new", d, JPEG);
      await vi.advanceTimersByTimeAsync(AUTHOR_LOOKUP_TIMEOUT_MS - 1);
      expect(poster.createMoving).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect((await run).status).toBe("posted");
      expect(poster.createMoving).toHaveBeenCalledTimes(1);
      expect(commentOf(poster)).not.toContain("автор");
      expect(commentOf(poster)).toContain("акт 3F9A12C0");
    } finally {
      vi.useRealTimers();
    }
  });

  it("S03b a synchronous throw in the lookup is treated as «no author»", async () => {
    const { d, poster } = deps({ authorName: () => { throw new Error("boom"); } });
    expect((await processAct(act(), "new", d, JPEG)).status).toBe("posted");
    expect(commentOf(poster)).not.toContain("автор");
  });

  it("S04 «·» and line breaks in the name → fields stay apart, act code still read back", async () => {
    const { d, poster } = deps({ authorName: vi.fn().mockResolvedValue("Іра · Бондар\r\nакт") });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", acceptance: null });
    expect(commentOf(poster).split(" · ")).toHaveLength(5);
    expect(commentOf(poster)).toContain(" · автор: Іра Бондар акт · фото:");
  });

  it("S05 200-char name → cut to 60", async () => {
    const { d, poster } = deps({ authorName: vi.fn().mockResolvedValue("Я".repeat(200)) });
    await processAct(act(), "new", d, JPEG);
    expect(commentOf(poster)).toContain(`автор: ${"Я".repeat(60)} · фото:`);
  });

  it("S06 name that looks like another act code → our code is still the one recognised", async () => {
    const { d, poster } = deps({ authorName: vi.fn().mockResolvedValue("акт DEADBEEF") });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", acceptance: null, verified: true });
    const route = await readRoute(act(), poster);
    expect(route).toEqual([expect.objectContaining({ act_code: "3F9A12C0", exact: true })]);
  });

  it("S07 «&moving[to_storage]=1» in the name cannot change the request fields", () => {
    const body = movingBody(act(), buildMovingComment("X", "3F9A12C0", null, "Іра&moving[to_storage]=1&ingredient[0][num]=999"));
    const sent = new URLSearchParams(new URLSearchParams(body).toString());
    expect(sent.get("moving[to_storage]")).toBe("54");
    expect(sent.get("ingredient[0][num]")).toBe("8");
    expect(sent.getAll("moving[to_storage]")).toHaveLength(1);
    expect(sent.get("moving[comment]")).toContain("автор: Іра&moving[to_storage]=1");
  });

  it("S08 apostrophes, Latin and emoji are kept as typed", () => {
    expect(buildMovingComment("X", "AB", null, "Дарʼя O'Neil Мар’яна 🙂")).toBe("Списання хлібу · X · акт AB · автор: Дарʼя O'Neil Мар’яна 🙂");
  });

  it("S09 name of separators only → no empty «автор:» field", () => {
    expect(buildMovingComment("X", "AB", null, " · ·\n ")).toBe("Списання хлібу · X · акт AB");
  });

  it("S10 no public base URL → comment ends with the author, no photo link", async () => {
    const { d, poster } = deps({ authorName: vi.fn().mockResolvedValue("Олена"), linkFor: () => null });
    await processAct(act(), "new", d, JPEG);
    expect(commentOf(poster)).toBe("Списання хлібу · Центральний · акт 3F9A12C0 · автор: Олена");
  });

  it("S11 longest possible comment stays bounded (store 60 + author 60 + link)", () => {
    const link = "https://appfeedbackgb.vercel.app/api/r/writeoff/3f9a12c0-5b1e-4c7a-9d2e-000000000001";
    const c = buildMovingComment("М".repeat(100), "3F9A12C0", link, "Я".repeat(100));
    expect(c.length).toBeLessThanOrEqual(260);
    expect(c).toMatch(/акт 3F9A12C0 · автор: Я{60} · фото: https:/);
  });

  it("S12 Poster rejects the moving → failed, one POST, name asked once", async () => {
    const authorName = vi.fn().mockResolvedValue("Олена");
    const { d, poster } = deps({ authorName });
    poster.createMoving.mockRejectedValueOnce(new PosterApiError("poster_rejected", "34: comment too long"));
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "failed", error: "poster_rejected" });
    expect(poster.createMoving).toHaveBeenCalledTimes(1);
    expect(authorName).toHaveBeenCalledTimes(1);
  });

  it("S13 Poster answers without an id but the moving (with author) exists → adopted", async () => {
    const poster = fakePoster();
    const real = poster.createMoving.getMockImplementation()!;
    poster.createMoving.mockImplementationOnce(async (b) => { await real(b); return null; });
    const { d } = deps({ poster, authorName: vi.fn().mockResolvedValue("Олена") });
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "posted", moving_id: 189512, acceptance: null });
    expect(poster.moves[0].comment).toContain("автор: Олена");
  });

  it("S14 Poster times out and nothing was created → uncertain, never a second POST", async () => {
    const { d, poster } = deps({ authorName: vi.fn().mockResolvedValue("Олена") });
    poster.createMoving.mockRejectedValueOnce(new PosterApiError("poster_unavailable"));
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "uncertain", error: "poster_uncertain" });
    expect(poster.createMoving).toHaveBeenCalledTimes(1);
  });

  it("S15 hand-made moving with a copied comment (other act code) → route_conflict, no POST, no lookup", async () => {
    const authorName = vi.fn().mockResolvedValue("Олена");
    const { d, poster } = deps({ authorName }, [exactMove(188000, { comment: "Списання хлібу · Центральний · акт DEADBEEF · автор: Олена" })]);
    const res = await processAct(act(), "new", d, JPEG);
    expect(res).toMatchObject({ status: "uncertain", error: "route_conflict" });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(authorName).not.toHaveBeenCalled();
  });

  it("S16 retry after an unknown outcome: our moving is there → adopted, no new comment, no lookup", async () => {
    const authorName = vi.fn().mockResolvedValue("Олена");
    const { d, poster } = deps({ authorName }, [exactMove(189000, { comment: "Списання хлібу · Центральний · акт 3F9A12C0 · автор: Олена · фото: x" })]);
    const res = await processAct(act({ last_error: "poster_uncertain" }), "uncertain", d);
    expect(res).toMatchObject({ status: "posted", moving_id: 189000 });
    expect(poster.createMoving).not.toHaveBeenCalled();
    expect(authorName).not.toHaveBeenCalled();
  });

  it("S17 admin presses «Повторити» on a seller's act → the comment names the seller (created_by)", async () => {
    const authorName = vi.fn(async (uid: string) => (uid === "seller-1" ? "Продавчиня" : "Адмін"));
    const { d, poster } = deps({ authorName });
    await processAct(act({ created_by: "seller-1", last_error: "poster_rejected" }), "failed", d);
    expect(authorName).toHaveBeenCalledWith("seller-1");
    expect(commentOf(poster)).toContain("автор: Продавчиня");
  });

  it("S18 name changed between attempts → the retry writes the current name", async () => {
    const authorName = vi.fn().mockResolvedValueOnce("Олена").mockResolvedValueOnce("Олена Коваль");
    const { d, poster } = deps({ authorName });
    poster.createMoving.mockRejectedValueOnce(new PosterApiError("poster_rejected", "x"));
    expect((await processAct(act(), "new", d, JPEG)).status).toBe("failed");
    expect((await processAct(act({ last_error: "poster_rejected" }), "failed", d)).status).toBe("posted");
    expect(commentOf(poster, 1)).toContain("автор: Олена Коваль");
  });

  it("S19 dry run → no lookup, no POST", async () => {
    const authorName = vi.fn().mockResolvedValue("Олена");
    const { d, poster } = deps({ dryRun: true, telegram: null, authorName });
    expect((await processAct(act(), "new", d, JPEG)).dry_run).toBe(true);
    expect(authorName).not.toHaveBeenCalled();
    expect(poster.createMoving).not.toHaveBeenCalled();
  });
});
