/**
 * Read model of the admin «Списання хліба» page: acts for a Kyiv date range,
 * KPIs and per-product totals. Read-only; cancelling a write-off is done by
 * hand in Poster.
 */
import { isWriteoffProductHidden } from "@/lib/writeoffHidden";

/** `cancelled` — a failed act the seller dropped; nothing exists in Poster. */
export type BreadActStatus = "posting" | "posted" | "failed" | "uncertain" | "cancelled";

export interface BreadActLine {
  product_id: number;
  name: string;
  num: number;
  category?: string;
  left_before: number | null;
  over_stock: boolean;
}

export interface BreadActRow {
  id: string;
  act_code: string;
  store_id: number;
  store_name: string;
  author_name: string | null;
  source: "home_store" | "replacement_permission" | "admin";
  status: BreadActStatus;
  dry_run: boolean;
  poster_moving_id: number | null;
  lines: BreadActLine[];
  total_qty: number;
  over_stock_count: number;
  photo_url: string | null;
  photo_deleted: boolean;
  tg_notified: boolean;
  last_error: string | null;
  created_at: string;
}

export interface BreadSummary {
  acts: number;
  posted_qty: number;
  stores: number;
  over_stock_acts: number;
  not_posted: number;
  dry_run_acts: number;
  /** shown in the table, excluded from every other KPI */
  cancelled_acts: number;
  /** real posted acts whose Poster moving did not match on read-back, or not alone on its route that day */
  readback_mismatch: number;
  readback_unverified: number;
  products: Array<{ name: string; qty: number }>;
}

/**
 * «Списано» counts only real posted acts; dry runs and unposted acts are shown
 * but not summed. Cancelled acts are listed in the table only.
 */
export function summarizeBreadActs(all: BreadActRow[]): BreadSummary {
  const rows = all.filter((r) => r.status !== "cancelled");
  const real = rows.filter((r) => r.status === "posted" && !r.dry_run);
  const products = new Map<string, number>();
  for (const r of real) {
    for (const l of r.lines) {
      // Parked products are not listed in the per-product summary (act lines keep them).
      if (isWriteoffProductHidden(l.product_id)) continue;
      products.set(l.name, (products.get(l.name) ?? 0) + l.num);
    }
  }
  return {
    acts: rows.length,
    posted_qty: real.reduce((acc, r) => acc + r.total_qty, 0),
    stores: new Set(rows.map((r) => r.store_id)).size,
    over_stock_acts: rows.filter((r) => r.over_stock_count > 0).length,
    not_posted: rows.filter((r) => r.status === "failed" || r.status === "uncertain").length,
    dry_run_acts: rows.filter((r) => r.dry_run).length,
    cancelled_acts: all.length - rows.length,
    readback_mismatch: real.filter((r) => r.last_error === "readback_mismatch" || r.last_error === "route_not_unique").length,
    readback_unverified: real.filter((r) => r.last_error === "readback_unavailable").length,
    products: [...products.entries()]
      .map(([name, qty]) => ({ name, qty }))
      .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, "uk")),
  };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Validates `from`/`to` (YYYY-MM-DD, from ≤ to, at most 93 days). */
export function parseRange(from: string | null, to: string | null): { from: string; to: string } | null {
  if (!from || !to || !DAY_RE.test(from) || !DAY_RE.test(to)) return null;
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a > b) return null;
  if ((b - a) / 86_400_000 > 93) return null;
  return { from, to };
}

export function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
