"use client";

import { useCallback, useEffect, useState } from "react";

interface Store {
  id: number;
  name: string;
  kind: "home" | "replacement";
}
interface StockItem {
  product_id: number;
  name: string;
  unit: string | null;
  quantity: number;
}
interface StockCategory {
  category_id: string;
  category_name: string;
  items: StockItem[];
}
interface Snapshot {
  store_id: number;
  storage_id: number | null;
  taken_at: string;
  status: "ok" | "storage_unmapped" | "poster_unavailable";
  categories: StockCategory[];
  total_items: number;
  total_in_stock: number;
}

function fmtQty(q: number): string {
  if (Number.isInteger(q)) return String(q);
  // Ukrainian decimal comma: 1.25 → «1,25».
  return q.toFixed(3).replace(/\.?0+$/, "").replace(".", ",");
}

function fmtTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("uk-UA", {
      timeZone: "Europe/Kyiv",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

/**
 * «Живі» залишки (Poster on demand). Parked behind a stub since the 15:00
 * daily cut became official; shown only when STOCK_LIVE_ENABLED=1.
 */
export function StockLiveView() {
  const [stores, setStores] = useState<Store[] | null>(null);
  const [storesError, setStoresError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showZero, setShowZero] = useState(true);

  // Load the seller's stores once.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/stock/stores", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { stores: Store[] };
        if (!active) return;
        setStores(data.stores);
        if (data.stores.length === 1) setSelected(data.stores[0].id);
      } catch {
        if (active) setStoresError("Не вдалося завантажити магазини");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const loadSnapshot = useCallback(async (storeId: number) => {
    setLoading(true);
    setError(null);
    setSnapshot(null);
    try {
      const res = await fetch(`/api/stock/snapshot?store_id=${storeId}`, { cache: "no-store" });
      const data = (await res.json()) as { snapshot?: Snapshot; error?: string };
      if (!res.ok || !data.snapshot) {
        if (data.snapshot) setSnapshot(data.snapshot);
        setError(
          data.error === "poster_unavailable"
            ? "Poster тимчасово недоступний"
            : "Не вдалося отримати залишки",
        );
        return;
      }
      setSnapshot(data.snapshot);
    } catch {
      setError("Не вдалося отримати залишки");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selected != null) void loadSnapshot(selected);
  }, [selected, loadSnapshot]);

  if (storesError) {
    return <p className="rounded-card border border-ink-300/20 bg-elev p-4 text-body text-ink-700">{storesError}</p>;
  }
  if (stores == null) {
    return <p className="px-1 text-body text-ink-500">Завантаження…</p>;
  }
  if (stores.length === 0) {
    return (
      <p className="rounded-card border border-ink-300/20 bg-elev p-4 text-body text-ink-700">
        До вашого профілю не прикріплено жодного магазину.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {/* Store selector (hidden when there is only one) */}
      {stores.length > 1 && (
        <div>
          <h2 className="mb-2 px-1 font-display text-[15px] font-semibold text-ink-900">Оберіть магазин</h2>
          <div className="flex flex-wrap gap-2">
            {stores.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelected(s.id)}
                className={`rounded-full border px-3 py-1.5 text-[13px] font-medium transition-all active:scale-95 ${
                  selected === s.id
                    ? "border-brand-500 bg-brand-500 text-on-brand"
                    : "border-ink-300/30 bg-elev text-ink-700"
                }`}
              >
                {s.name}
                {s.kind === "replacement" ? " · заміна" : ""}
              </button>
            ))}
          </div>
        </div>
      )}

      {loading && <p className="px-1 text-body text-ink-500">Отримуємо залишки з Poster…</p>}

      {error && !loading && (
        <div className="rounded-card border border-danger/30 bg-danger-soft p-4 text-body text-ink-900">
          {error}
          {selected != null && (
            <button
              type="button"
              onClick={() => loadSnapshot(selected)}
              className="mt-2.5 block w-full rounded-card bg-elev py-2 text-[13px] font-medium text-ink-700 shadow-soft transition-all active:scale-[0.99]"
            >
              Спробувати ще раз
            </button>
          )}
        </div>
      )}

      {snapshot && snapshot.status === "storage_unmapped" && (
        <p className="rounded-card border border-warning/40 bg-warning-soft p-4 text-body text-ink-900">
          Для цього магазину не підтверджено склад у Poster.
        </p>
      )}

      {snapshot && snapshot.status === "ok" && (
        <>
          <div className="flex items-center justify-between px-1">
            <p className="text-[12px] text-ink-500">
              Зріз: сьогодні {fmtTime(snapshot.taken_at)} (Київ) · {snapshot.total_in_stock} у наявності з{" "}
              {snapshot.total_items}
            </p>
            <button
              type="button"
              onClick={() => selected != null && loadSnapshot(selected)}
              className="rounded-full bg-elev px-3 py-1 text-[12px] font-medium text-ink-700 shadow-soft transition-all active:scale-95"
            >
              ↻ Оновити
            </button>
          </div>

          <label className="flex items-center gap-2 px-1 text-[13px] text-ink-700">
            <input type="checkbox" checked={showZero} onChange={(e) => setShowZero(e.target.checked)} />
            Показувати нульові залишки
          </label>

          {selected != null && (
            <a
              href={`/api/stock/report?store_id=${selected}`}
              className="block rounded-card bg-brand-500 py-3 text-center font-display text-[15px] font-bold text-on-brand shadow-soft transition-all active:scale-[0.99]"
            >
              ⬇ Завантажити PDF
            </a>
          )}

          {snapshot.categories.map((cat) => {
            const items = showZero ? cat.items : cat.items.filter((i) => i.quantity > 0);
            if (items.length === 0) return null;
            return (
              <div key={cat.category_id} className="rounded-card border border-ink-300/20 bg-elev p-4 shadow-soft">
                <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-ink-500">
                  {cat.category_name}
                </div>
                {items.map((item) => (
                  <div key={item.product_id} className="flex items-center justify-between py-1 text-[13px]">
                    <span className={item.quantity > 0 ? "text-ink-700" : "text-ink-500"}>{item.name}</span>
                    <span className={`font-bold ${item.quantity > 0 ? "text-ink-900" : "text-ink-500"}`}>
                      {fmtQty(item.quantity)} {item.unit ?? ""}
                    </span>
                  </div>
                ))}
              </div>
            );
          })}

          {snapshot.categories.length === 0 ? (
            <p className="rounded-card border border-ink-300/20 bg-elev p-4 text-body text-ink-700">
              Немає товарів для відображення.
            </p>
          ) : (
            !showZero &&
            snapshot.total_in_stock === 0 && (
              <p className="rounded-card border border-ink-300/20 bg-elev p-4 text-body text-ink-700">
                Зараз нічого немає в наявності. Увімкніть «Показувати нульові залишки», щоб побачити весь список.
              </p>
            )
          )}
        </>
      )}
    </div>
  );
}
