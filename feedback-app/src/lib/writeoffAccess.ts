/**
 * Who may write off bread for which store, plus the bounded multipart parser
 * for the act submission. Shared by every /api/writeoff/* route.
 */
import { getSellerStores, type SellerStore } from "./stock";
import { sniffImage } from "./writeoffService";
import type { ActSource } from "./writeoffService";

type Db = any;

export interface WriteoffActor {
  uid: string;
  isAdmin: boolean;
  /** Stores this actor may use. Admins: every store. */
  stores: SellerStore[];
}

/**
 * Re-reads role / is_active from the DB (the signed session can be up to 14
 * days stale) and resolves the allowed stores. null = forbidden.
 */
export async function loadWriteoffActor(db: Db, uid: string): Promise<WriteoffActor | null> {
  const { data: user, error } = await db.from("users").select("role, is_active").eq("id", uid).maybeSingle();
  if (error || !user || !user.is_active) return null;
  const isAdmin = user.role === "admin" || user.role === "super_admin";
  if (isAdmin) {
    const { data, error: storesError } = await db.from("v_stores").select("id, name");
    if (storesError) return null;
    const stores: SellerStore[] = (data ?? [])
      .map((s: { id: number; name: string }) => ({ id: Number(s.id), name: s.name, kind: "home" as const }))
      .sort((a: SellerStore, b: SellerStore) => a.name.localeCompare(b.name, "uk"));
    return { uid, isAdmin, stores };
  }
  const stores = await getSellerStores(db, uid);
  if (stores == null) return null;
  return { uid, isAdmin, stores };
}

export function actSourceFor(actor: WriteoffActor, storeId: number): ActSource | null {
  const store = actor.stores.find((s) => s.id === storeId);
  if (!store) return null;
  if (actor.isAdmin) return "admin";
  return store.kind === "home" ? "home_store" : "replacement_permission";
}

// ------------------------------------------------------------ submission --

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const MAX_REQUEST_BYTES = MAX_PHOTO_BYTES + 64 * 1024;
export const MAX_ITEMS = 200;
export const MAX_ITEM_QTY = 10_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export interface ParsedSubmission {
  storeId: number;
  csid: string;
  items: Array<{ product_id: number; num: number }>;
  photo: { bytes: Uint8Array; mime: string };
  /** Admin's explicit «second write-off today» after seeing the existing movings. */
  confirmSecond: boolean;
}

export type SubmissionError =
  | "invalid_body"
  | "payload_too_large"
  | "invalid_store"
  | "invalid_submission_id"
  | "invalid_items"
  | "invalid_line"
  | "photo_required"
  | "photo_too_large"
  | "invalid_photo_type";

/** Reads a multipart body without ever holding more than MAX_REQUEST_BYTES. */
export async function readBoundedForm(req: Request): Promise<FormData | "too_large" | null> {
  const contentType = req.headers.get("content-type");
  if (!contentType?.startsWith("multipart/form-data") || !req.body) return null;
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_REQUEST_BYTES) return "too_large";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) return "too_large";
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return await new Request(req.url, { method: "POST", headers: { "content-type": contentType }, body: bytes }).formData();
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function parseSubmission(form: FormData): Promise<ParsedSubmission | { error: SubmissionError }> {
  const storeId = Number(form.get("store_id"));
  if (!Number.isInteger(storeId) || storeId <= 0) return { error: "invalid_store" };
  const csid = form.get("client_submission_id");
  if (!isUuid(csid)) return { error: "invalid_submission_id" };

  let rawItems: unknown;
  try {
    rawItems = JSON.parse(String(form.get("items") ?? ""));
  } catch {
    return { error: "invalid_items" };
  }
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > MAX_ITEMS) {
    return { error: "invalid_items" };
  }
  const items: ParsedSubmission["items"] = [];
  for (const raw of rawItems) {
    const r = (raw ?? {}) as { product_id?: unknown; num?: unknown };
    const pid = Number(r.product_id);
    const num = Number(r.num);
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isInteger(num) || num <= 0 || num > MAX_ITEM_QTY) {
      return { error: "invalid_line" };
    }
    items.push({ product_id: pid, num });
  }

  const photo = form.get("photo");
  if (!(photo instanceof Blob) || photo.size === 0) return { error: "photo_required" };
  if (photo.size > MAX_PHOTO_BYTES) return { error: "photo_too_large" };
  const bytes = new Uint8Array(await photo.arrayBuffer());
  const type = sniffImage(bytes);
  if (!type) return { error: "invalid_photo_type" };

  return { storeId, csid, items, photo: { bytes, mime: type.mime }, confirmSecond: form.get("confirm_second") === "1" };
}
