/**
 * Bread write-off draft on the phone (offline plan, stage 1).
 *
 * Saved in IndexedDB right before «Підтвердити» sends the act, so a dropped
 * connection or a closed Telegram WebView does not lose the positions and the
 * photo. The draft keeps the act's client_submission_id: sending it again is
 * the same act on the server (it finds the stored act by that id), never a
 * second Poster moving. One draft per user (key = session uid).
 *
 * The draft is dropped as soon as the server has answered definitively (the
 * act exists on the server — «Мої акти» take over — or the server refused
 * it); it is kept only when no answer came (network, timeout) or the server
 * itself was unavailable (5xx).
 */

export interface WriteoffDraft {
  uid: string;
  csid: string;
  store_id: number;
  store_name: string;
  items: Array<{ product_id: number; num: number; name: string }>;
  total_qty: number;
  photo: Blob;
  /** ISO time the act was confirmed on the phone. */
  saved_at: string;
  /** A request with this csid may have reached the server. */
  sent: boolean;
  /** Admin confirmed a second write-off of the day for this act. */
  confirm_second?: boolean;
}

/** How long «Підтвердити» waits for the server before showing «no answer». */
export const WRITEOFF_REQUEST_TIMEOUT_MS = 40_000;

/** Server answers that end the draft's life even though they are 5xx. */
const FINAL_5XX = new Set(["writeoff_disabled", "not_installed", "photo_storage_failed"]);

/**
 * keep — no answer or the server could not do its job: the draft stays so the
 * act can be sent again (same id). drop — the server decided.
 */
export function draftDisposition(res: { status: number; body: Record<string, unknown> } | null): "keep" | "drop" {
  if (!res) return "keep";
  if (res.body.ok === true || typeof res.body.act_id === "string") return "drop";
  if (res.status >= 500 && !FINAL_5XX.has(String(res.body.error ?? ""))) return "keep";
  return "drop";
}

/** Kyiv calendar day "YYYY-MM-DD". */
export function kyivDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Kyiv",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * A draft from an earlier Kyiv day is never sent again from the phone: the
 * moving would land on today's date (offline plan §3.4). It may only be
 * deleted; if it had been sent, «Мої акти» show what the server did.
 */
export function isDraftStale(draft: Pick<WriteoffDraft, "saved_at">, now: Date): boolean {
  const saved = new Date(draft.saved_at);
  if (Number.isNaN(saved.getTime())) return true;
  return kyivDay(saved) !== kyivDay(now);
}

/** Quantities of the draft that are still in today's catalog; the rest is reported. */
export function restoreQuantities(
  draft: Pick<WriteoffDraft, "items">,
  catalogIds: Set<number>,
): { qty: Record<number, number>; missing: string[] } {
  const qty: Record<number, number> = {};
  const missing: string[] = [];
  for (const it of draft.items) {
    if (catalogIds.has(it.product_id) && Number.isSafeInteger(it.num) && it.num > 0) qty[it.product_id] = it.num;
    else missing.push(it.name);
  }
  return { qty, missing };
}

/** Shape check of what came back from IndexedDB (older versions, manual edits). */
export function isWriteoffDraft(v: unknown): v is WriteoffDraft {
  const d = v as WriteoffDraft;
  return (
    !!d &&
    typeof d.uid === "string" &&
    typeof d.csid === "string" &&
    Number.isSafeInteger(d.store_id) &&
    Array.isArray(d.items) &&
    typeof d.saved_at === "string" &&
    typeof d.sent === "boolean" &&
    typeof Blob !== "undefined" &&
    d.photo instanceof Blob
  );
}

// ------------------------------------------------------------ IndexedDB ----

const DB_NAME = "writeoff_draft_db";
const STORE = "drafts";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.indexedDB) {
      reject(new Error("indexeddb_unavailable"));
      return;
    }
    const req = window.indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "uid" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Never throws: a phone without IndexedDB simply has no draft. */
export async function saveWriteoffDraft(draft: WriteoffDraft): Promise<boolean> {
  try {
    await run("readwrite", (s) => s.put(draft));
    return true;
  } catch {
    return false;
  }
}

export async function loadWriteoffDraft(uid: string): Promise<WriteoffDraft | null> {
  try {
    const v = await run("readonly", (s) => s.get(uid));
    return isWriteoffDraft(v) ? v : null;
  } catch {
    return null;
  }
}

export async function deleteWriteoffDraft(uid: string): Promise<void> {
  try {
    await run("readwrite", (s) => s.delete(uid));
  } catch {
    // nothing stored — nothing to delete
  }
}
