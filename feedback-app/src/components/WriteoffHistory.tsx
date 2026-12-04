"use client";

import { useCallback, useEffect, useState } from "react";
import { CameraIcon, ChevronDownIcon } from "@/components/icons";

interface ActLine {
  name: string;
  num: number;
  category: string;
  left_before: number | null;
  over_stock: boolean;
}
interface Act {
  act_id: string;
  act_code: string;
  store_name: string;
  status: "posting" | "posted" | "failed" | "uncertain" | "cancelled";
  dry_run: boolean;
  moving_id: number | null;
  total_qty: number;
  over_stock_count: number;
  lines: ActLine[];
  photo_url: string | null;
  photo_deleted: boolean;
  can_retry: boolean;
  /** only `failed` acts: nothing was written to Poster */
  can_cancel: boolean;
  photo_missing: boolean;
  created_at: string;
}

const RETRY_ERRORS: Record<string, string> = {
  poster_rejected: "Poster не прийняв переміщення. Спробуйте пізніше.",
  poster_uncertain: "Poster не відповів. Натисніть ще раз — спершу перевіримо, чи акт уже є.",
  check_failed: "Не вдалося перевірити Poster. Спробуйте за хвилину.",
  in_progress: "Акт уже обробляється.",
  photo_missing: "Фото не збереглося — створіть акт заново.",
  forbidden: "Немає доступу до цього магазину.",
  cancelled: "Акт скасовано.",
  retry_too_soon: "Зачекайте хвилину — перед повтором ще раз перевіримо Poster.",
  route_conflict: "Зупинено: у Poster на цьому маршруті інше переміщення. Зверніться до адміністратора.",
  dry_run_blocked: "Увімкнено сухий прогін — повторіть після його вимкнення.",
  poster_unavailable: "Poster недоступний. Спробуйте за хвилину.",
};

const CANCEL_ERRORS: Record<string, string> = {
  not_cancellable: "Цей акт уже не можна скасувати — оновіть сторінку.",
  in_progress: "Акт саме проводиться — спробуйте за хвилину.",
  forbidden: "Немає доступу до цього магазину.",
  moving_exists: "Переміщення цього акта вже є в Poster — натисніть «Повторити».",
  poster_unavailable: "Poster недоступний — не можемо перевірити, спробуйте за хвилину.",
};

function kyivDay(iso: string): string {
  const d = new Date(iso);
  const fmt = (x: Date) =>
    new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
  const time = new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(d);
  const now = new Date();
  if (fmt(d) === fmt(now)) return `Сьогодні, ${time}`;
  if (fmt(d) === fmt(new Date(now.getTime() - 86_400_000))) return `Вчора, ${time}`;
  const day = new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", day: "numeric", month: "long" }).format(d);
  return `${day}, ${time}`;
}

function positionsWord(n: number): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "позиція";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "позиції";
  return "позицій";
}

function StatusPill({ act }: { act: Act }) {
  if (act.status === "posted") {
    return (
      <span className="pill !px-2 !py-0.5 bg-success-soft text-success">
        {act.dry_run ? "Сухий прогін" : `Проведено${act.moving_id != null ? ` · #${act.moving_id}` : ""}`}
      </span>
    );
  }
  if (act.status === "posting") return <span className="pill !px-2 !py-0.5 bg-brand-50 text-brand-600">Проводиться…</span>;
  if (act.status === "uncertain") return <span className="pill !px-2 !py-0.5 bg-warning-soft text-warning">Перевіряється</span>;
  if (act.status === "cancelled") return <span className="pill !px-2 !py-0.5 bg-elev2 text-ink-500">Скасовано</span>;
  return <span className="pill !px-2 !py-0.5 bg-danger-soft text-danger">Не проведено</span>;
}

export function WriteoffHistory() {
  const [acts, setActs] = useState<Act[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch("/api/writeoff/mine", { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { acts?: Act[]; error?: string };
      if (!res.ok) {
        setError(body.error === "not_installed" ? "Розділ ще не активовано." : "Не вдалося завантажити акти.");
        return;
      }
      setActs(body.acts ?? []);
    } catch {
      setError("Немає зв'язку. Спробуйте ще раз.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function retry(act: Act) {
    setBusy(act.act_id);
    setRowError((prev) => ({ ...prev, [act.act_id]: "" }));
    try {
      const res = await fetch(`/api/writeoff/${act.act_id}/retry`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !body.ok) {
        setRowError((prev) => ({ ...prev, [act.act_id]: RETRY_ERRORS[body.error ?? ""] ?? "Не вдалося провести акт." }));
      }
      await load();
    } catch {
      setRowError((prev) => ({ ...prev, [act.act_id]: "Немає зв'язку. Спробуйте ще раз." }));
    } finally {
      setBusy(null);
    }
  }

  async function cancel(act: Act) {
    setBusy(act.act_id);
    setRowError((prev) => ({ ...prev, [act.act_id]: "" }));
    try {
      const res = await fetch(`/api/writeoff/${act.act_id}/cancel`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !body.ok) {
        setRowError((prev) => ({ ...prev, [act.act_id]: CANCEL_ERRORS[body.error ?? ""] ?? "Не вдалося скасувати акт." }));
      }
      setConfirmCancel(null);
      await load();
    } catch {
      setRowError((prev) => ({ ...prev, [act.act_id]: "Немає зв'язку. Спробуйте ще раз." }));
    } finally {
      setBusy(null);
    }
  }

  if (error) {
    return (
      <div className="callout callout-danger">
        <div className="flex-1">
          <span className="callout-title">{error}</span>
          <button type="button" className="btn-ghost mt-2 !h-10 w-full" onClick={() => void load()}>
            Спробувати ще раз
          </button>
        </div>
      </div>
    );
  }
  if (acts == null) return <p className="px-1 text-body text-ink-500">Завантаження…</p>;

  return (
    <div>
      <h2 className="mb-3 px-1 font-display text-[15px] font-semibold text-ink-900">Останні 30 днів</h2>
      {acts.length === 0 ? (
        <p className="card p-4 text-body text-ink-700">Ще немає жодного акта списання.</p>
      ) : (
        <div className="space-y-2.5">
          {acts.map((act) => {
            const expanded = open === act.act_id;
            return (
              <div
                key={act.act_id}
                className={`card overflow-hidden ${act.status === "failed" ? "!border-danger/30" : ""}`}
              >
                <button
                  type="button"
                  className="flex w-full gap-3 p-3 text-left"
                  onClick={() => setOpen(expanded ? null : act.act_id)}
                  aria-expanded={expanded}
                >
                  {act.photo_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={act.photo_url} alt="" className="h-14 w-14 flex-shrink-0 rounded-app object-cover" />
                  ) : (
                    <span className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-app bg-elev2 text-ink-500">
                      <CameraIcon size={20} />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="font-display text-[15px] font-bold text-ink-900">{kyivDay(act.created_at)}</span>
                      <span className="flex-shrink-0 text-[13px] font-semibold text-ink-900">{act.total_qty} шт</span>
                    </span>
                    <span className="block text-[13px] text-ink-700">
                      {act.store_name} · {act.lines.length} {positionsWord(act.lines.length)}
                    </span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <StatusPill act={act} />
                      {act.over_stock_count > 0 ? (
                        <span className="pill !px-2 !py-0.5 bg-warning-soft text-warning">більше залишку</span>
                      ) : null}
                      <ChevronDownIcon
                        size={16}
                        className={`ml-auto text-ink-500 transition-transform ${expanded ? "rotate-180" : ""}`}
                      />
                    </span>
                  </span>
                </button>

                {confirmCancel === act.act_id ? (
                  <div className="mx-3 mb-3 rounded-app bg-elev2 p-3">
                    <p className="text-[13px] text-ink-900">
                      <b>Скасувати акт?</b> У Poster його немає — нічого не спишеться. Якщо хліб треба списати,
                      створіть новий акт.
                    </p>
                    <div className="mt-2.5 flex gap-2">
                      <button
                        type="button"
                        className="btn-ghost !h-10 flex-1"
                        disabled={busy === act.act_id}
                        onClick={() => setConfirmCancel(null)}
                      >
                        Ні
                      </button>
                      <button
                        type="button"
                        className="btn-danger !h-10 flex-1"
                        disabled={busy === act.act_id}
                        onClick={() => void cancel(act)}
                      >
                        {busy === act.act_id ? "Скасовуємо…" : "Так, скасувати"}
                      </button>
                    </div>
                  </div>
                ) : act.can_retry || act.can_cancel ? (
                  <div className="flex gap-2 px-3 pb-3">
                    {act.can_retry ? (
                      <button
                        type="button"
                        className="btn-danger !h-10 flex-1"
                        disabled={busy === act.act_id}
                        onClick={() => void retry(act)}
                      >
                        {busy === act.act_id ? "Проводимо…" : "Повторити"}
                      </button>
                    ) : null}
                    {act.can_cancel ? (
                      <button
                        type="button"
                        className="btn-ghost !h-10 flex-1"
                        disabled={busy === act.act_id}
                        onClick={() => setConfirmCancel(act.act_id)}
                      >
                        Скасувати
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {act.photo_missing ? (
                  <p className="px-3 pb-3 text-meta text-danger">Фото не збереглося — скасуйте цей акт і створіть новий.</p>
                ) : null}
                {rowError[act.act_id] ? (
                  <p className="px-3 pb-3 text-meta text-danger">{rowError[act.act_id]}</p>
                ) : null}

                {expanded ? (
                  <div className="border-t border-ink-300/20 px-3 pb-3 pt-2">
                    <div className="divide-y divide-ink-300/20 text-[14px]">
                      {act.lines.map((l, i) => (
                        <div key={i} className="flex justify-between gap-3 py-1.5">
                          <span className="min-w-0">
                            <span className="text-ink-900">{l.name}</span>
                            {l.over_stock ? (
                              <span className="block text-[12px] font-medium text-warning">
                                більше залишку{l.left_before != null ? ` (${l.left_before} шт)` : ""}
                              </span>
                            ) : null}
                          </span>
                          <b className="flex-shrink-0 text-ink-900">{l.num} шт</b>
                        </div>
                      ))}
                    </div>
                    <p className="mt-2 text-[12px] text-ink-500">
                      Акт <span className="font-mono">{act.act_code}</span>
                      {act.moving_id != null ? ` · переміщення #${act.moving_id}` : ""}
                    </p>
                    {act.photo_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={act.photo_url} alt="Фото списання" className="mt-2 w-full rounded-app object-cover" />
                    ) : act.photo_deleted ? (
                      <p className="mt-2 text-[12px] text-ink-500">Фото видалено (зберігаються 90 днів).</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-4 px-1 text-center text-[12px] text-ink-500">
        Натисніть на акт — позиції та фото.
        <br />
        Фото зберігаються 90 днів.
      </p>
    </div>
  );
}
