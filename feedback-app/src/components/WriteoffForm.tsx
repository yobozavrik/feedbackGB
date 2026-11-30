"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

interface Store {
  id: number;
  name: string;
  kind: "home" | "replacement";
}
interface Item {
  product_id: number;
  ingredient_id: number;
  name: string;
  unit: string;
  category_id: string;
  category_name: string;
}
interface Category {
  category_id: string;
  category_name: string;
  items: Item[];
}

const ERROR_TEXT: Record<string, string> = {
  storage_unmapped: "Для цього магазину не підтверджено склад у Poster.",
  poster_unavailable: "Poster тимчасово недоступний. Спробуйте ще раз.",
  in_progress: "Акт уже обробляється.",
  product_not_allowed: "Якусь позицію не можна списати. Оновіть сторінку.",
  forbidden: "Немає доступу до магазину.",
};

export function WriteoffForm() {
  const [stores, setStores] = useState<Store[] | null>(null);
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [qty, setQty] = useState<Record<number, number>>({});
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const csidRef = useRef<string>(crypto.randomUUID());

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [sRes, cRes] = await Promise.all([
          fetch("/api/stock/stores", { cache: "no-store" }),
          fetch("/api/writeoff/catalog", { cache: "no-store" }),
        ]);
        if (!sRes.ok || !cRes.ok) throw new Error();
        const sData = (await sRes.json()) as { stores: Store[] };
        const cData = (await cRes.json()) as { categories: Category[] };
        if (!active) return;
        setStores(sData.stores);
        setCategories(cData.categories);
        if (sData.stores.length === 1) setSelected(sData.stores[0].id);
      } catch {
        if (active) setLoadError("Не вдалося завантажити дані");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const setItemQty = useCallback((productId: number, value: number) => {
    setQty((prev) => {
      const next = { ...prev };
      if (value <= 0) delete next[productId];
      else next[productId] = Math.floor(value);
      return next;
    });
  }, []);

  const totals = useMemo(() => {
    const entries = Object.entries(qty);
    const sum = entries.reduce((acc, [, v]) => acc + v, 0);
    return { positions: entries.length, sum };
  }, [qty]);

  const submit = useCallback(async () => {
    if (selected == null || totals.positions === 0 || submitting) return;
    setSubmitting(true);
    setError(null);
    setResult(null);
    try {
      const items = Object.entries(qty).map(([pid, num]) => ({ product_id: Number(pid), num }));
      const res = await fetch("/api/writeoff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ store_id: selected, client_submission_id: csidRef.current, items }),
      });
      const data = (await res.json()) as { ok?: boolean; moving_id?: number; error?: string };
      if (!res.ok || !data.ok) {
        setError(ERROR_TEXT[data.error ?? ""] ?? "Не вдалося створити акт");
        return;
      }
      setResult(`Акт створено · переміщення #${data.moving_id ?? "—"} → «Списання ХЛІБА»`);
      setQty({});
      csidRef.current = crypto.randomUUID(); // fresh id for the next act
    } catch {
      setError("Мережа недоступна. Спробуйте ще раз.");
    } finally {
      setSubmitting(false);
    }
  }, [selected, qty, totals.positions, submitting]);

  if (loadError) {
    return <p className="rounded-card border border-ink-300/20 bg-elev p-4 text-body text-ink-700">{loadError}</p>;
  }
  if (stores == null || categories == null) {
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
    <div className="space-y-4 pb-28">
      {stores.length > 1 && (
        <div>
          <h2 className="mb-2 px-1 font-display text-[15px] font-semibold text-ink-900">Магазин</h2>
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

      {categories.map((cat) => (
        <div key={cat.category_id} className="rounded-card border border-ink-300/20 bg-elev p-3 shadow-soft">
          <div className="mb-2 px-1 text-[11px] font-bold uppercase tracking-wide text-ink-500">
            {cat.category_name}
          </div>
          {cat.items.map((item) => (
            <Stepper
              key={item.product_id}
              label={item.name}
              unit={item.unit}
              value={qty[item.product_id] ?? 0}
              onChange={(v) => setItemQty(item.product_id, v)}
            />
          ))}
        </div>
      ))}

      {result && (
        <p className="rounded-card border border-success/40 bg-success-soft p-3 text-body text-ink-900">{result}</p>
      )}
      {error && (
        <p className="rounded-card border border-danger/40 bg-danger-soft p-3 text-body text-ink-900">{error}</p>
      )}

      {/* Sticky confirm bar */}
      <div className="fixed inset-x-0 bottom-0 border-t border-ink-300/20 bg-elev/95 p-3 backdrop-blur">
        <div className="mx-auto max-w-md">
          <p className="mb-2 px-1 text-[12px] text-ink-500">
            Разом: {totals.positions} позицій · {totals.sum} шт · → «Списання ХЛІБА»
          </p>
          <button
            type="button"
            onClick={submit}
            disabled={selected == null || totals.positions === 0 || submitting}
            className="w-full rounded-card bg-brand-500 py-3 text-center font-display text-[15px] font-bold text-on-brand shadow-soft transition-all active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-ink-300/40 disabled:text-ink-500"
          >
            {submitting ? "Створюємо…" : "Підтвердити списання"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Stepper({
  label,
  unit,
  value,
  onChange,
}: {
  label: string;
  unit: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center justify-between py-1.5">
      <span className={`pr-2 text-[13px] ${value > 0 ? "font-semibold text-ink-900" : "text-ink-700"}`}>
        {label}
      </span>
      <div className="flex flex-shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => onChange(value - 1)}
          disabled={value <= 0}
          className="flex h-8 w-8 items-center justify-center rounded-app border border-ink-300/40 text-[18px] text-ink-700 active:scale-90 disabled:opacity-40"
          aria-label="менше"
        >
          −
        </button>
        <input
          inputMode="numeric"
          value={value === 0 ? "" : String(value)}
          onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, "")) || 0)}
          placeholder="0"
          className="h-8 w-12 rounded-app border border-ink-300/40 bg-bg text-center text-input font-semibold text-ink-900"
        />
        <button
          type="button"
          onClick={() => onChange(value + 1)}
          className="flex h-8 w-8 items-center justify-center rounded-app border border-ink-300/40 text-[18px] text-ink-700 active:scale-90"
          aria-label="більше"
        >
          +
        </button>
        <span className="w-6 text-[11px] text-ink-500">{unit}</span>
      </div>
    </div>
  );
}
