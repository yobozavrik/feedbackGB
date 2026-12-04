import { afterEach, describe, expect, it, vi } from "vitest";
import { isDefinitePosterRejection, PosterApiError, posterPost } from "@/lib/poster";

function answer(body: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("posterPost — answers of storage.createMoving seen live", () => {
  it('{"success":1,"response":5} → 5', async () => {
    answer({ success: 1, response: 5 });
    await expect(posterPost("storage.createMoving", "SECRET", {})).resolves.toBe(5);
  });

  it("explicit error (34 from_storage is empty, 2026-12-04) → poster_rejected with Poster's reason, no token", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer({ error: 34, message: "from_storage is empty" });
    const err = (await posterPost<number>("storage.createMoving", "SECRET", {}).catch((e: unknown) => e)) as PosterApiError;
    expect(err).toBeInstanceOf(PosterApiError);
    expect(isDefinitePosterRejection(err)).toBe(true);
    expect(err.detail).toBe("34: from_storage is empty");
    expect(String(err.detail)).not.toContain("SECRET");
  });

  it('{"success":0,"error":null,...,"response":null} (nightly movings 13.11 / 04.12) → unknown, NOT a rejection', async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer({ success: 0, error: null, message: null, response: null });
    const err = (await posterPost<number>("storage.createMoving", "SECRET", {}).catch((e: unknown) => e)) as PosterApiError;
    expect(err).toBeInstanceOf(PosterApiError);
    expect(err.code).toBe("poster_invalid_response");
    expect(isDefinitePosterRejection(err)).toBe(false);
  });
});
