import {
  buildStoreStockSnapshot,
  isStockExcludedStore,
  loadPosterCatalog,
  type PosterCatalog,
  type StockCategory,
  type StoreStockSnapshot,
} from "./stock";

/**
 * Daily 15:00 (Kyiv) stock snapshot — docs/STOCK_1500_PLAN_2026-12-03.md.
 * An external scheduler calls the cron at 15:00, 15:05 and 15:10; each run
 * fills only the stores still missing or failed for the day, keeps 7 days and
 * notifies sellers once per day.
 */

export const KYIV_TZ = "Europe/Kyiv";
export const SNAPSHOT_HOUR_KYIV = 15;
/** Runs at minute ≥ this are the last retry of the day: notify even if some stores failed. */
export const FINAL_RUN_MINUTE = 10;
/** Cron window: a call outside 15:00–15:29 Kyiv is skipped (unless forced). */
export const RUN_WINDOW_MINUTES = 30;
/** Days of snapshots kept in the DB (today included). */
export const KEEP_DAYS = 7;

export type DailyStatus = "ok" | "storage_unmapped" | "failed";

export interface DailyData {
  categories: StockCategory[];
  total_items: number;
  total_in_stock: number;
}

export interface DailyRow {
  store_id: number;
  snapshot_date: string;
  status: DailyStatus;
  storage_id: number | null;
  taken_at: string;
  data: DailyData;
  attempts: number;
  last_error: string | null;
}

export interface KyivParts {
  date: string; // YYYY-MM-DD
  hour: number;
  minute: number;
}

export function kyivParts(now: Date): KyivParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: KYIV_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")),
    minute: Number(get("minute")),
  };
}

/** Calendar arithmetic on a YYYY-MM-DD string (no timezone involved). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Persistence boundary (Supabase in prod, in-memory in tests).

export interface StockDailyRepo {
  /** Active store ids (v_stores.is_active), minus STOCK_EXCLUDED_STORE_IDS. */
  listStoreIds(): Promise<number[]>;
  getRowsForDate(date: string): Promise<Pick<DailyRow, "store_id" | "status" | "attempts">[]>;
  upsertRows(rows: DailyRow[]): Promise<void>;
  /** Delete snapshots and run rows with snapshot_date < `date`. */
  deleteBefore(date: string): Promise<void>;
  /** Compare-and-set: true only for the first caller of the day. */
  claimNotify(date: string): Promise<boolean>;
  setNotifiedCount(date: string, count: number): Promise<void>;
  /** Active sellers with a home store or an active replacement permission (excluded stores do not count). */
  listNotifiableSellerIds(): Promise<string[]>;
  insertNotifications(rows: StockNotification[]): Promise<void>;
}

export interface StockNotification {
  recipient_user_id: string;
  type: "stock.snapshot_ready";
  title: string;
  body: string;
  payload: Record<string, unknown>;
}

export interface RunDeps {
  loadCatalog: (token: string, useCache: boolean) => Promise<PosterCatalog>;
  build: (storeId: number, token: string, catalog: PosterCatalog) => Promise<StoreStockSnapshot>;
}

const defaultDeps: RunDeps = {
  loadCatalog: loadPosterCatalog,
  build: buildStoreStockSnapshot,
};

export interface RunResult {
  date: string;
  stores: number;
  attempted: number;
  ok: number;
  storage_unmapped: number;
  failed: number;
  notify: "sent" | "already_sent" | "waiting_retry" | "no_stores";
  notified: number;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

function fmtDateUk(date: string): string {
  const [y, m, d] = date.split("-");
  return `${d}.${m}.${y}`;
}

export async function runStockDaily(
  repo: StockDailyRepo,
  token: string,
  now: Date,
  opts: { final: boolean; concurrency?: number },
  deps: RunDeps = defaultDeps,
): Promise<RunResult> {
  const today = kyivParts(now).date;
  const storeIds = await repo.listStoreIds();
  const existing = new Map((await repo.getRowsForDate(today)).map((r) => [r.store_id, r]));
  const todo = storeIds.filter((id) => {
    const r = existing.get(id);
    return !r || r.status === "failed";
  });

  const fresh: DailyRow[] = [];
  if (todo.length > 0) {
    // Fresh catalog for the official cut (no 10-minute cache).
    let catalog: PosterCatalog | null = null;
    let catalogError: string | null = null;
    try {
      catalog = await deps.loadCatalog(token, false);
    } catch {
      catalogError = "poster_catalog_unavailable";
    }
    const snaps = catalog
      ? await mapLimit(todo, opts.concurrency ?? 4, async (id) => {
          // One store blowing up must not lose the others: count it as failed.
          try {
            return await deps.build(id, token, catalog as PosterCatalog);
          } catch {
            return null;
          }
        })
      : todo.map(() => null);

    todo.forEach((storeId, i) => {
      const snap = snaps[i];
      const status: DailyStatus =
        snap == null || snap.status === "poster_unavailable"
          ? "failed"
          : snap.status === "storage_unmapped"
            ? "storage_unmapped"
            : "ok";
      fresh.push({
        store_id: storeId,
        snapshot_date: today,
        status,
        storage_id: snap?.storage_id ?? null,
        taken_at: snap?.taken_at ?? now.toISOString(),
        data: {
          categories: status === "ok" && snap ? snap.categories : [],
          total_items: status === "ok" && snap ? snap.total_items : 0,
          total_in_stock: status === "ok" && snap ? snap.total_in_stock : 0,
        },
        attempts: (existing.get(storeId)?.attempts ?? 0) + 1,
        last_error: status === "failed" ? (catalogError ?? "poster_unavailable") : null,
      });
    });
    await repo.upsertRows(fresh);
  }

  await repo.deleteBefore(addDays(today, -(KEEP_DAYS - 1)));

  const statusOf = new Map<number, DailyStatus>();
  for (const [id, r] of existing) statusOf.set(id, r.status);
  for (const r of fresh) statusOf.set(r.store_id, r.status);
  let ok = 0;
  let unmapped = 0;
  let failed = 0;
  for (const id of storeIds) {
    const s = statusOf.get(id);
    if (s === "ok") ok += 1;
    else if (s === "storage_unmapped") unmapped += 1;
    else failed += 1;
  }

  const base = { date: today, stores: storeIds.length, attempted: todo.length, ok, storage_unmapped: unmapped, failed };
  if (storeIds.length === 0) return { ...base, notify: "no_stores", notified: 0 };
  if (failed > 0 && !opts.final) return { ...base, notify: "waiting_retry", notified: 0 };
  if (!(await repo.claimNotify(today))) return { ...base, notify: "already_sent", notified: 0 };

  const sellers = await repo.listNotifiableSellerIds();
  const anyOk = ok > 0;
  const title = anyOk ? "Залишки на 15:00 готові" : "Залишки на 15:00 не вдалося отримати";
  const body = anyOk
    ? `Зріз за ${fmtDateUk(today)}. Відкрийте «Залишки», оберіть магазин і завантажте PDF.`
    : "Poster не відповів. У «Залишках» показано останній доступний зріз.";
  const rows: StockNotification[] = sellers.map((uid) => ({
    recipient_user_id: uid,
    type: "stock.snapshot_ready",
    title,
    body,
    payload: { kind: "stock_daily", date: today },
  }));
  if (rows.length > 0) await repo.insertNotifications(rows);
  await repo.setNotifiedCount(today, rows.length);
  return { ...base, notify: "sent", notified: rows.length };
}

// ---------------------------------------------------------------------------
// Supabase implementation.

type Db = { from: (table: string) => any };

function check<T>(res: { data: T; error: unknown }, what: string): T {
  if (res.error) throw new Error(`db_error:${what}`);
  return res.data;
}

export function supabaseStockDailyRepo(db: Db): StockDailyRepo {
  return {
    async listStoreIds() {
      const data = check(await db.from("v_stores").select("id, is_active"), "v_stores") as
        | { id: number; is_active: boolean }[]
        | null;
      return (data ?? []).filter((s) => s.is_active && !isStockExcludedStore(s.id)).map((s) => s.id);
    },
    async getRowsForDate(date) {
      const data = check(
        await db.from("stock_daily_snapshots").select("store_id, status, attempts").eq("snapshot_date", date),
        "snapshots_read",
      );
      return (data ?? []) as Pick<DailyRow, "store_id" | "status" | "attempts">[];
    },
    async upsertRows(rows) {
      const now = new Date().toISOString();
      check(
        await db
          .from("stock_daily_snapshots")
          .upsert(rows.map((r) => ({ ...r, updated_at: now })), { onConflict: "store_id,snapshot_date" }),
        "snapshots_upsert",
      );
    },
    async deleteBefore(date) {
      check(await db.from("stock_daily_snapshots").delete().lt("snapshot_date", date), "snapshots_cleanup");
      check(await db.from("stock_daily_runs").delete().lt("snapshot_date", date), "runs_cleanup");
    },
    async claimNotify(date) {
      check(
        await db
          .from("stock_daily_runs")
          .upsert({ snapshot_date: date }, { onConflict: "snapshot_date", ignoreDuplicates: true }),
        "runs_insert",
      );
      const data = check(
        await db
          .from("stock_daily_runs")
          .update({ notified_at: new Date().toISOString() })
          .eq("snapshot_date", date)
          .is("notified_at", null)
          .select("snapshot_date"),
        "runs_claim",
      ) as unknown[] | null;
      return (data ?? []).length === 1;
    },
    async setNotifiedCount(date, count) {
      check(
        await db.from("stock_daily_runs").update({ notified_count: count }).eq("snapshot_date", date),
        "runs_count",
      );
    },
    async listNotifiableSellerIds() {
      const [usersRes, permsRes] = await Promise.all([
        db.from("users").select("id, store_id").eq("role", "seller").eq("is_active", true),
        db.from("seller_store_permissions").select("seller_id, store_id").is("revoked_at", null),
      ]);
      const users = (check(usersRes, "users") ?? []) as { id: string; store_id: number | null }[];
      const perms = (check(permsRes, "permissions") ?? []) as { seller_id: string; store_id: number }[];
      // A seller whose only stores are excluded from «Залишки» has nothing to open.
      const withPermission = new Set(
        perms.filter((p) => !isStockExcludedStore(Number(p.store_id))).map((p) => p.seller_id),
      );
      return users
        .filter((u) => (u.store_id != null && !isStockExcludedStore(u.store_id)) || withPermission.has(u.id))
        .map((u) => u.id);
    },
    async insertNotifications(rows) {
      check(await db.from("notifications").insert(rows), "notifications_insert");
    },
  };
}

// ---------------------------------------------------------------------------
// Reading for the seller UI.

export interface LatestStoreSnapshot {
  /** Latest successful snapshot (null when none in the last 7 days). */
  snapshot: StoreStockSnapshot | null;
  snapshot_date: string | null;
  /** The newest row of any status — lets the UI say «today's cut failed». */
  latest_date: string | null;
  latest_status: DailyStatus | null;
}

function toSnapshot(storeId: number, row: { storage_id: number | null; taken_at: string; data: unknown }): StoreStockSnapshot {
  const d = (row.data ?? {}) as Partial<DailyData>;
  const categories = Array.isArray(d.categories) ? d.categories : [];
  return {
    store_id: storeId,
    storage_id: row.storage_id,
    taken_at: row.taken_at,
    status: "ok",
    categories,
    total_items: Number.isFinite(d.total_items) ? Number(d.total_items) : 0,
    total_in_stock: Number.isFinite(d.total_in_stock) ? Number(d.total_in_stock) : 0,
  };
}

export async function getLatestStoreSnapshot(db: Db, storeId: number): Promise<LatestStoreSnapshot> {
  const res = await db
    .from("stock_daily_snapshots")
    .select("snapshot_date, status, storage_id, taken_at, data")
    .eq("store_id", storeId)
    .order("snapshot_date", { ascending: false })
    .limit(KEEP_DAYS);
  // Until migration 062 is applied the table does not exist: show «no cuts yet»
  // instead of an error (42P01 = Postgres, PGRST205 = PostgREST schema cache).
  const code = (res.error as { code?: string } | null)?.code;
  if (code === "42P01" || code === "PGRST205") {
    return { snapshot: null, snapshot_date: null, latest_date: null, latest_status: null };
  }
  const rows = check(res, "snapshots_latest") as
    | { snapshot_date: string; status: DailyStatus; storage_id: number | null; taken_at: string; data: unknown }[]
    | null;
  const list = rows ?? [];
  const latest = list[0] ?? null;
  const okRow = list.find((r) => r.status === "ok") ?? null;
  return {
    snapshot: okRow ? toSnapshot(storeId, okRow) : null,
    snapshot_date: okRow?.snapshot_date ?? null,
    latest_date: latest?.snapshot_date ?? null,
    latest_status: latest?.status ?? null,
  };
}
