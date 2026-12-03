import { describe, expect, it, vi } from "vitest";
import {
  runBreadWriteoffMaintenance,
  type MaintenanceDeps,
  type PendingTelegramAct,
} from "../breadWriteoffMaintenance";

const NOW = new Date("2026-12-03T00:35:00Z");

function pending(over: Partial<PendingTelegramAct> = {}): PendingTelegramAct {
  return {
    id: "a1", act_code: "3F9A12C0", store_id: 7, poster_moving_id: 189512,
    lines: [{ name: "Багет", num: 8, category: "Хліб", left_before: 6, over_stock: true }],
    total_qty: 8, photo_path: "7/d/a1.jpg", photo_mime: "image/jpeg", tg_attempts: 1,
    created_at: "2026-12-02T16:00:00Z", ...over,
  };
}

function deps(over: Partial<MaintenanceDeps> = {}) {
  const d: MaintenanceDeps = {
    listExpiredPhotos: vi.fn(async () => []),
    removePhotos: vi.fn(async () => true),
    markPhotosDeleted: vi.fn(async () => undefined),
    markStuckUncertain: vi.fn(async () => 0),
    listTelegramPending: vi.fn(async () => []),
    downloadPhoto: vi.fn(async () => new Uint8Array([0xff, 0xd8, 0xff])),
    storeNames: vi.fn(async () => new Map([[7, "Центральний"]])),
    sendTelegram: vi.fn(async () => 42),
    markTelegram: vi.fn(async () => undefined),
    linkFor: (id) => `https://admin.example/api/r/writeoff/${id}`,
    now: () => NOW,
    ...over,
  };
  return d;
}

describe("bread write-off maintenance", () => {
  it("deletes photos older than 90 days and marks the acts", async () => {
    const d = deps({ listExpiredPhotos: vi.fn(async () => [{ id: "a", photo_path: "p/a.jpg" }, { id: "b", photo_path: "p/b.jpg" }]) });
    const r = await runBreadWriteoffMaintenance(d);
    expect(d.listExpiredPhotos).toHaveBeenCalledWith("2026-09-04T00:35:00.000Z");
    expect(d.removePhotos).toHaveBeenCalledWith(["p/a.jpg", "p/b.jpg"]);
    expect(d.markPhotosDeleted).toHaveBeenCalledWith(["a", "b"], NOW.toISOString());
    expect(r.photos_deleted).toBe(2);
  });

  it("does not mark acts when the bucket refuses the delete", async () => {
    const d = deps({
      listExpiredPhotos: vi.fn(async () => [{ id: "a", photo_path: "p/a.jpg" }]),
      removePhotos: vi.fn(async () => false),
    });
    const r = await runBreadWriteoffMaintenance(d);
    expect(d.markPhotosDeleted).not.toHaveBeenCalled();
    expect(r.photos_failed).toBe(1);
  });

  it("moves acts stuck in posting for over an hour to uncertain", async () => {
    const d = deps({ markStuckUncertain: vi.fn(async () => 3) });
    const r = await runBreadWriteoffMaintenance(d);
    expect(d.markStuckUncertain).toHaveBeenCalledWith("2026-12-02T23:35:00.000Z");
    expect(r.stuck_to_uncertain).toBe(3);
  });

  it("resends Telegram with the stored photo and counts attempts", async () => {
    const d = deps({ listTelegramPending: vi.fn(async () => [pending()]) });
    const r = await runBreadWriteoffMaintenance(d);
    expect(d.listTelegramPending).toHaveBeenCalledWith("2026-12-01T00:35:00.000Z");
    const caption = (d.sendTelegram as ReturnType<typeof vi.fn>).mock.calls[0][2] as string;
    expect(caption).toContain("Центральний");
    expect(caption).toContain("#189512");
    expect(caption).toContain("https://admin.example/api/r/writeoff/a1");
    expect(caption).not.toContain("СУХИЙ ПРОГІН");
    expect(d.markTelegram).toHaveBeenCalledWith("a1", { tg_message_id: 42, tg_notified_at: NOW.toISOString(), tg_attempts: 2 });
    expect(r.telegram_sent).toBe(1);
  });

  it("a failed resend only bumps the attempt counter", async () => {
    const d = deps({
      listTelegramPending: vi.fn(async () => [pending()]),
      sendTelegram: vi.fn(async () => { throw new Error("telegram_http_400"); }),
    });
    const r = await runBreadWriteoffMaintenance(d);
    expect(d.markTelegram).toHaveBeenCalledWith("a1", { tg_attempts: 2 });
    expect(r.telegram_failed).toBe(1);
  });

  it("without a configured bot nothing is sent", async () => {
    const d = deps({ sendTelegram: null });
    const r = await runBreadWriteoffMaintenance(d);
    expect(d.listTelegramPending).not.toHaveBeenCalled();
    expect(r.telegram_skipped).toBe(true);
  });
});
