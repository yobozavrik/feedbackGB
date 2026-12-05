"use client";

import { useCallback, useEffect, useState } from "react";
import { StockLiveView } from "@/components/StockLiveView";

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
  taken_at: string;
  categories: StockCategory[];
  total_items: number;
  total_in_stock: number;
}
type DailyStatus = "ok" | "storage_unmapped" | "failed";
interface Daily {
  snapshot: Snapshot | null;
  snapshot_date: string | null;
  latest_date: string | null;
  latest_status: DailyStatus | null;
  today: string;
  kyiv_hour: number;
}

function fmtQty(q: number): string {
  if (Number.isInteger(q)) return String(q);
  // Ukrainian decimal comma: 1.25 → «1,25».
  return q.toFixed(3).replace(/\.?0+$/, "").replace(".", ",");
}

function fmtTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(
      new Date(iso),
    );
  } catch {
    return "";
  }
}

function prevDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** «03.12 (сьогодні)» / «02.12 (вчора)» / «29.11». */
function dayLabel(date: string, today: string): string {
  const [, m, d] = date.split("-");
  const short = `${d}.${m}`;
  if (date === today) return `${short} (сьогодні)`;
  if (date === prevDay(today)) return `${short} (вчора)`;
  return short;
}

const card = "rounded-card border border-ink-300/20 bg-elev p-4 text-body text-ink-700";
const warn = "rounded-card border border-warning/40 bg-warning-soft p-4 text-body text-ink-900";

/**
 * «Залишки» — the official daily 15:00 cut per store. A seller picks one of
 * their stores (home or replacement; nothing is remembered) and downloads the
 * stored PDF. Before 15:00 the latest (yesterday's) cut is shown. Live stock is
 * a disabled «скоро» stub unless STOCK_LIVE_ENABLED=1.
 */
export function StockView({ liveEnabled }: { liveEnabled: boolean }) {
  const [stores, setStores] = useState<Store[] | null>(null);
  const [excludedOnly, setExcludedOnly] = useState(false);
  const [storesError, setStoresError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [daily, setDaily] = useState<Daily | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showZero, setShowZero] = useState(true);
  const [showLive, setShowLive] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/stock/stores", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { stores: Store[]; excluded?: number };
        if (!active) return;
        setStores(data.stores);
        setExcludedOnly(data.stores.length === 0 && (data.excluded ?? 0) > 0);
        if (data.stores.length === 1) setSelected(data.stores[0].id);
      } catch {
        if (active) setStoresError("Не вдалося завантажити магазини");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const loadDaily = useCallback(async (storeId: number) => {
    setLoading(true);
    setError(null);
    setDaily(null);
    try {
      const res = await fetch(`/api/stock/daily?store_id=${storeId}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setDaily((await res.json()) as Daily);
    } catch {
      setError("Не вдалося завантажити зріз залишків");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selected != null) void loadDaily(selected);
  }, [selected, loadDaily]);

  if (storesError) return <p className={card}>{storesError}</p>;
  if (stores == null) return <p className="px-1 text-body text-ink-500">Завантаження…</p>;
  if (stores.length === 0) {
    return (
      <p className={card}>
        {excludedOnly
          ? "Для вашого магазину зріз залишків не формується."
          : "До вашого профілю не прикріплено жодного магазину."}
      </p>
    );
  }

  const snap = daily?.snapshot ?? null;
  const today = daily?.today ?? "";
  const todayMissing = daily != null && daily.latest_date !== today;
  const todayFailed = daily != null && daily.latest_date === today && daily.latest_status === "failed";
  const unmapped = daily != null && daily.latest_status === "storage_unmapped";
  const negativeCount = snap ? snap.categories.reduce((n, c) => n + c.items.filter((i) => i.quantity < 0).length, 0) : 0;

  return (
    <div className="space-y-4">
      {stores.length > 1 && (
        <div>
          <h2 className="mb-2 px-1 font-display text-[15px] font-semibold text-ink-900">
            Оберіть магазин, де ви зараз
          </h2>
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

      {loading && <p className="px-1 text-body text-ink-500">Завантажуємо зріз…</p>}

      {error && !loading && (
        <div className="rounded-card border border-danger/30 bg-danger-soft p-4 text-body text-ink-900">
          {error}
          {selected != null && (
            <button
              type="button"
              onClick={() => loadDaily(selected)}
              className="mt-2.5 block w-full rounded-card bg-elev py-2 text-[13px] font-medium text-ink-700 shadow-soft transition-all active:scale-[0.99]"
            >
              Спробувати ще раз
            </button>
          )}
        </div>
      )}

      {daily && !loading && (
        <>
          {unmapped && <p className={warn}>Для цього магазину не підтверджено склад у Poster — зріз не формується.</p>}
          {todayFailed && (
            <p className={warn}>
              Сьогоднішній зріз о 15:00 не вдався (Poster не відповів).
              {snap ? " Показано останній доступний." : ""}
            </p>
          )}
          {todayMissing && !unmapped && (
            <p className={card}>
              {daily.kyiv_hour < 15
                ? "Сьогоднішній зріз з'явиться о 15:00."
                : "Сьогоднішнього зрізу ще немає — він формується о 15:00, зазвичай за кілька хвилин."}
            </p>
          )}

          {!snap && !unmapped && <p className={card}>Зрізів за останні дні немає.</p>}

          {snap && daily.snapshot_date && (
            <>
              <p className="px-1 text-[12px] text-ink-500">
                Зріз на 15:00 · {dayLabel(daily.snapshot_date, today)} · зафіксовано о {fmtTime(snap.taken_at)} (Київ) ·{" "}
                {snap.total_in_stock} у наявності з {snap.total_items}
              </p>

              <a
                href={`/api/stock/daily/report?store_id=${selected}`}
                className="block rounded-card bg-brand-500 py-3 text-center font-display text-[15px] font-bold text-on-brand shadow-soft transition-all active:scale-[0.99]"
              >
                ⬇ Завантажити PDF · {dayLabel(daily.snapshot_date, today)}
              </a>

              <label className="flex items-center gap-2 px-1 text-[13px] text-ink-700">
                <input type="checkbox" checked={showZero} onChange={(e) => setShowZero(e.target.checked)} />
                Показувати нульові залишки
              </label>

              {negativeCount > 0 && (
                <p className="rounded-card border border-danger/20 bg-danger-soft px-4 py-2.5 text-[13px] text-danger">
                  Від’ємні залишки: {negativeCount} — виділено червоним.
                </p>
              )}

              {snap.categories.map((cat) => {
                // «Hide zero» hides only zeros: a negative leftover is an error worth seeing.
                const items = showZero ? cat.items : cat.items.filter((i) => i.quantity !== 0);
                if (items.length === 0) return null;
                return (
                  <div key={cat.category_id} className="rounded-card border border-ink-300/20 bg-elev p-4 shadow-soft">
                    <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-ink-500">
                      {cat.category_name}
                    </div>
                    {items.map((item) => {
                      const negative = item.quantity < 0;
                      return (
                        <div
                          key={item.product_id}
                          data-negative={negative || undefined}
                          className={`flex items-center justify-between py-1 text-[13px] ${
                            negative ? "-mx-2 rounded-md bg-danger-soft px-2 text-danger" : ""
                          }`}
                        >
                          <span className={negative ? "" : item.quantity > 0 ? "text-ink-700" : "text-ink-500"}>
                            {item.name}
                          </span>
                          <span
                            className={`font-bold ${negative ? "" : item.quantity > 0 ? "text-ink-900" : "text-ink-500"}`}
                          >
                            {fmtQty(item.quantity)} {item.unit ?? ""}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              {snap.categories.length === 0 ? (
                <p className={card}>Немає товарів для відображення.</p>
              ) : (
                !showZero &&
                snap.total_in_stock === 0 &&
                negativeCount === 0 && (
                  <p className={card}>
                    На момент зрізу нічого не було в наявності. Увімкніть «Показувати нульові залишки», щоб побачити весь
                    список.
                  </p>
                )
              )}
            </>
          )}
        </>
      )}

      {/* «Живі» залишки: stub until STOCK_LIVE_ENABLED=1 (code kept in StockLiveView). */}
      <button
        type="button"
        disabled={!liveEnabled}
        onClick={() => setShowLive((v) => !v)}
        className="block w-full rounded-card border border-ink-300/30 bg-elev py-2.5 text-center text-[13px] font-medium text-ink-700 transition-all active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {liveEnabled ? (showLive ? "Сховати залишки зараз" : "Залишки зараз") : "Залишки зараз — скоро"}
      </button>
      {liveEnabled && showLive && <StockLiveView />}
    </div>
  );
}
