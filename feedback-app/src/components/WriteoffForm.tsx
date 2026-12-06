"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Header } from "@/components/Header";
import { compressImage } from "@/components/PhotoInput";
import {
  AlertTriangleIcon,
  CameraIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  InfoIcon,
  RefreshIcon,
  XIcon,
} from "@/components/icons";
import { DEFAULT_MIN_DIMENSION } from "@/lib/photoCompression";
import { dataUrlToBlob } from "@/lib/dataUrlBlob";
import {
  deleteWriteoffDraft,
  draftDisposition,
  isDraftStale,
  loadWriteoffDraft,
  saveWriteoffDraft,
  WRITEOFF_REQUEST_TIMEOUT_MS,
  type WriteoffDraft,
} from "@/lib/writeoffDraft";

/**
 * «Списання хлібу» (plan §13): A — positions + mandatory photo, B — confirm,
 * C — result. The act is sent as multipart (data + one compressed photo).
 * One client_submission_id per act: «Повторити» resends the SAME id, so the
 * server retries the stored act instead of creating a second Poster moving.
 */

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
  left?: number | null;
  /** Server chain check: the item is not on the store storage in pieces. */
  blocked?: string | null;
}
interface Category {
  category_id: string;
  category_name: string;
  items: Item[];
}
interface TodayAct {
  created_at: string;
  total_qty: number;
}
/** A moving store → «Списання ХЛІБА» already in Poster today. */
interface RouteMoveInfo {
  moving_id: number;
  time: string;
  qty: number;
  act_code: string | null;
}
interface Photo {
  dataUrl: string;
  blob: Blob;
}
type Step = "select" | "confirm" | "result";
interface ActResult {
  kind: "success" | "error" | "checking";
  /** stored act behind an error (server keeps it) and its status */
  act_id?: string;
  actStatus?: string;
  title?: string;
  text?: string;
  canRetry?: boolean;
  act_code?: string;
  moving_id?: number | null;
  dry_run?: boolean;
  telegram?: "sent" | "skipped" | "failed";
  total_qty?: number;
  positions?: number;
  created_at?: string;
}

const PHOTO_MAX_BYTES = 280 * 1024;
const PHOTO_MAX_DIMENSION = 1600;

const ERROR_TEXT: Record<string, { title: string; text: string; canRetry: boolean }> = {
  route_has_moving_today: {
    title: "Сьогодні вже є списання в Poster",
    text: "З цього магазину на «Списання ХЛІБА» сьогодні вже проведено переміщення. Друге списання за день — тільки через адміністратора.",
    canRetry: false,
  },
  open_act_exists: {
    title: "Є незавершений акт",
    text: "Спершу завершіть або скасуйте попередній акт у «Мої акти».",
    canRetry: false,
  },
  route_conflict: {
    title: "Зупинено: у Poster інше переміщення",
    text: "На маршруті магазин → «Списання ХЛІБА» є переміщення, яке не збігається з актом. Акт збережено, нічого не записано. Зверніться до адміністратора.",
    canRetry: false,
  },
  retry_too_soon: {
    title: "Зачекайте хвилину",
    text: "Перед повтором ще раз перевіримо Poster — повторіть приблизно за хвилину.",
    canRetry: true,
  },
  moving_exists: {
    title: "Переміщення вже є в Poster",
    text: "Цей акт скасувати не можна — його переміщення знайдено. Натисніть «Повторити», щоб завершити акт.",
    canRetry: true,
  },
  dry_run_blocked: {
    title: "Сухий прогін увімкнено",
    text: "Цей акт уже пробували провести в Poster. Повторіть після вимкнення сухого прогону.",
    canRetry: false,
  },
  poster_rejected: {
    title: "Poster не прийняв переміщення",
    text: "Акт і фото збережено. Спробуйте ще раз — другого переміщення не буде.",
    canRetry: true,
  },
  poster_uncertain: {
    title: "Poster не відповів",
    text: "Акт і фото збережено. Натисніть «Повторити» — спершу перевіримо, чи переміщення вже є в Poster.",
    canRetry: true,
  },
  check_failed: {
    title: "Не вдалося перевірити Poster",
    text: "Акт і фото збережено. Спробуйте ще раз за хвилину — другого переміщення не буде.",
    canRetry: true,
  },
  poster_unavailable: {
    title: "Poster тимчасово недоступний",
    text: "Акт і фото збережено. Спробуйте ще раз — другого переміщення не буде.",
    canRetry: true,
  },
  photo_storage_failed: {
    title: "Фото не збереглося",
    text: "Без фото акт не проводиться. Спробуйте ще раз.",
    canRetry: true,
  },
  network: {
    title: "Немає зв'язку",
    text: "Акт збережено на телефоні. Перевірте інтернет і натисніть «Повторити». Двічі акт не проведеться.",
    canRetry: true,
  },
  timeout: {
    title: "Сервер не відповів вчасно",
    text: "Акт міг уже провестися. Натисніть «Повторити» — спершу перевіримо, чи він є, другого переміщення не буде. Акт збережено на телефоні.",
    canRetry: true,
  },
  in_progress: {
    title: "Акт уже обробляється",
    text: "Зачекайте кілька секунд і перевірте «Мої акти».",
    canRetry: false,
  },
  photo_missing: {
    title: "Фото не збереглося",
    text: "Створіть акт заново з новим фото.",
    canRetry: false,
  },
  storage_unmapped: {
    title: "Склад магазину не налаштований",
    text: "Для цього магазину в Poster немає одного складу. Зверніться до адміністратора.",
    canRetry: false,
  },
  spot_not_found: {
    title: "Магазин не знайдено в Poster",
    text: "Зверніться до адміністратора: магазин не зіставлено з точкою Poster.",
    canRetry: false,
  },
  spot_name_mismatch: {
    title: "Магазин не збігається з Poster",
    text: "Назва точки в Poster інша. Зверніться до адміністратора.",
    canRetry: false,
  },
  storage_not_found: {
    title: "Склад магазину не знайдено",
    text: "Склад у Poster видалено або змінено. Зверніться до адміністратора.",
    canRetry: false,
  },
  storage_name_mismatch: {
    title: "Склад не збігається з магазином",
    text: "У Poster до точки прив'язано склад з іншою назвою. Зверніться до адміністратора.",
    canRetry: false,
  },
  storage_changed: {
    title: "Склад магазину змінився",
    text: "Після створення акта склад у Poster змінено. Акт не проведено, зверніться до адміністратора.",
    canRetry: false,
  },
  destination_invalid: {
    title: "Склад «Списання ХЛІБА» недоступний",
    text: "Склад списання в Poster не знайдено або перейменовано. Зверніться до адміністратора.",
    canRetry: false,
  },
  product_not_in_storage: {
    title: "Позиції немає на складі магазину",
    text: "Оновіть сторінку й оберіть позиції ще раз.",
    canRetry: false,
  },
  unit_not_pieces: {
    title: "Позиція обліковується не в штуках",
    text: "Таку позицію не можна списати з апки. Зверніться до адміністратора.",
    canRetry: false,
  },
  product_not_allowed: {
    title: "Позицію не можна списати",
    text: "Оновіть сторінку й оберіть позиції ще раз.",
    canRetry: false,
  },
  cancelled: { title: "Акт скасовано", text: "Створіть новий акт.", canRetry: false },
  writeoff_disabled: {
    title: "Списання тимчасово вимкнено",
    text: "Створення актів зараз недоступне. Списуйте хліб як раніше.",
    canRetry: false,
  },
  not_installed: {
    title: "Розділ ще не активовано",
    text: "Списання з фото запрацює після оновлення бази. Зверніться до адміністратора.",
    canRetry: false,
  },
  forbidden: { title: "Немає доступу до магазину", text: "Оберіть свій магазин.", canRetry: false },
  photo_required: { title: "Додайте фото", text: "Без фото акт не проводиться.", canRetry: false },
  photo_too_large: { title: "Фото завелике", text: "Перезніміть фото.", canRetry: false },
  invalid_photo_type: { title: "Непідтримуване фото", text: "Перезніміть фото камерою.", canRetry: false },
};

function errorView(code: string): ActResult {
  const e = ERROR_TEXT[code] ?? { title: "Не вдалося створити акт", text: "Спробуйте ще раз.", canRetry: true };
  return { kind: "error", ...e };
}

function kyivTime(iso: string): string {
  return new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}
function kyivDateTime(iso: string): string {
  return new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}
function positionsWord(n: number): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "позиція";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "позиції";
  return "позицій";
}
function actsWord(n: number): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "акт";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "акти";
  return "актів";
}


export function WriteoffForm() {
  const [stores, setStores] = useState<Store[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [leftStatus, setLeftStatus] = useState<string>("ok");
  const [chainError, setChainError] = useState<string | null>(null);
  const [today, setToday] = useState<TodayAct[]>([]);
  const [routeToday, setRouteToday] = useState<RouteMoveInfo[] | null>(null);
  const [canConfirmSecond, setCanConfirmSecond] = useState(false);
  const [confirmSecond, setConfirmSecond] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [qty, setQty] = useState<Record<number, number>>({});
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("select");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ActResult | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Categories start collapsed (Крафтовий хліб / Пиріжечки are long lists).
  const [openCats, setOpenCats] = useState<Set<string>>(() => new Set());
  const toggleCat = useCallback((id: string) => {
    setOpenCats((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const csidRef = useRef<string>(crypto.randomUUID());
  // Logged-in user (drafts are kept per user on a shared phone).
  const [uid, setUid] = useState<string | null>(null);
  // An act left unfinished on this phone by an earlier visit (no answer came).
  const [orphanDraft, setOrphanDraft] = useState<WriteoffDraft | null>(null);
  // Set while «Повторити» must resend a resumed draft rather than the form.
  const draftRef = useRef<WriteoffDraft | null>(null);
  const sentRef = useRef(false); // csid already used for a request
  const cameraRef = useRef<HTMLInputElement>(null);

  /** Any edit after a request means a different act → new id. */
  const touch = useCallback(() => {
    if (sentRef.current) {
      csidRef.current = crypto.randomUUID();
      sentRef.current = false;
    }
  }, []);

  // Who is logged in + an unfinished act of theirs on this phone.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { user?: { uid?: string } | null };
        const id = data.user?.uid ?? null;
        if (!active || !id) return;
        setUid(id);
        const d = await loadWriteoffDraft(id);
        if (active && d) setOrphanDraft(d);
      } catch {
        // offline: no draft banner, the form itself shows the error
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (step === "select") draftRef.current = null;
  }, [step]);

  // Stores
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/stock/stores", { cache: "no-store" });
        if (!res.ok) throw new Error();
        const data = (await res.json()) as { stores: Store[] };
        if (!active) return;
        setStores(data.stores);
        if (data.stores.length === 1) setSelected(data.stores[0].id);
      } catch {
        if (active) setLoadError("Не вдалося завантажити магазини");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Catalog + leftovers + today's acts for the selected store
  const loadCatalog = useCallback(async (storeId: number) => {
    setCatalogLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(`/api/writeoff/catalog?store_id=${storeId}`, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as {
        categories: Category[];
        left_status?: string;
        chain_error?: string | null;
        today?: TodayAct[];
        route_today?: RouteMoveInfo[] | null;
        can_confirm_second?: boolean;
      };
      setCategories(data.categories);
      setLeftStatus(data.left_status ?? "ok");
      setChainError(data.chain_error ?? null);
      setToday(data.today ?? []);
      setRouteToday(data.route_today ?? null);
      setCanConfirmSecond(!!data.can_confirm_second);
      setConfirmSecond(false);
    } catch {
      setLoadError("Не вдалося завантажити каталог. Перевірте зв'язок і спробуйте ще раз.");
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selected != null) void loadCatalog(selected);
  }, [selected, loadCatalog]);

  const items = useMemo(() => (categories ?? []).flatMap((c) => c.items), [categories]);
  const chosen = useMemo(
    () => items.filter((it) => (qty[it.product_id] ?? 0) > 0).map((it) => ({ ...it, num: qty[it.product_id] })),
    [items, qty],
  );
  const total = chosen.reduce((acc, it) => acc + it.num, 0);
  const overStock = chosen.filter((it) => it.left != null && it.num > (it.left as number));
  const store = stores?.find((s) => s.id === selected) ?? null;
  // The server refuses an act when the chain (spot → storage → «Списання
  // ХЛІБА») fails or Poster cannot be read — do not let the seller fill it in.
  // Like the server: a moving store → 54 already in Poster today stops the
  // act; only an admin may confirm a second write-off of the day.
  const routeBusy = (routeToday?.length ?? 0) > 0;
  const canContinue =
    selected != null &&
    chosen.length > 0 &&
    photo != null &&
    !photoBusy &&
    leftStatus === "ok" &&
    routeToday != null &&
    (!routeBusy || (canConfirmSecond && confirmSecond));

  const setItemQty = useCallback(
    (productId: number, value: number) => {
      touch();
      setQty((prev) => {
        const next = { ...prev };
        if (!Number.isFinite(value) || value <= 0) delete next[productId];
        else next[productId] = Math.min(9999, Math.floor(value));
        return next;
      });
    },
    [touch],
  );

  async function onPhotoFile(file: File | undefined) {
    if (!file) return;
    setPhotoBusy(true);
    setPhotoError(null);
    try {
      const dataUrl = await compressImage(file, PHOTO_MAX_BYTES, PHOTO_MAX_DIMENSION, DEFAULT_MIN_DIMENSION, false);
      const blob = dataUrlToBlob(dataUrl);
      touch();
      setPhoto({ dataUrl, blob });
    } catch {
      setPhotoError("Не вдалося обробити фото. Зробіть знімок ще раз.");
    } finally {
      setPhotoBusy(false);
      if (cameraRef.current) cameraRef.current.value = "";
    }
  }

  /**
   * Sends one act and shows the outcome. The draft is written to the phone
   * BEFORE the request (offline plan, stage 1): a dropped connection or a
   * closed WebView keeps positions + photo + the same client_submission_id.
   */
  const sendAct = useCallback(
    async (d: WriteoffDraft) => {
      setSubmitting(true);
      setNotice(null);
      setStep("result");
      setResult({ kind: "checking", title: "Проводимо акт…", text: "Зберігаємо фото і створюємо переміщення в Poster." });
      if (d.uid) await saveWriteoffDraft(d);

      const form = new FormData();
      form.set("store_id", String(d.store_id));
      form.set("client_submission_id", d.csid);
      form.set("items", JSON.stringify(d.items.map((it) => ({ product_id: it.product_id, num: it.num }))));
      if (d.confirm_second) form.set("confirm_second", "1");
      const ext = d.photo.type === "image/webp" ? "webp" : "jpg";
      form.set("photo", d.photo, `writeoff.${ext}`);

      // No answer within the timeout is an unknown outcome, never a failure:
      // the server may still be writing to Poster. «Повторити» resends the
      // same id — the server then finds the act instead of making a second one.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), WRITEOFF_REQUEST_TIMEOUT_MS);
      let res: { status: number; body: Record<string, unknown> } | null = null;
      let timedOut = false;
      try {
        const r = await fetch("/api/writeoff", { method: "POST", body: form, signal: controller.signal });
        res = { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
      } catch {
        timedOut = controller.signal.aborted;
      } finally {
        clearTimeout(timer);
      }
      if (d.uid && draftDisposition(res) === "drop") await deleteWriteoffDraft(d.uid);
      return { res, timedOut };
    },
    [],
  );

  const submit = useCallback(async () => {
    if (submitting) return;
    const resend = draftRef.current;
    let d: WriteoffDraft;
    if (resend) {
      d = resend;
    } else {
      if (selected == null || !photo || chosen.length === 0) return;
      d = {
        uid: uid ?? "",
        csid: csidRef.current,
        store_id: selected,
        store_name: store?.name ?? "",
        items: chosen.map((it) => ({ product_id: it.product_id, num: it.num, name: it.name })),
        total_qty: total,
        photo: photo.blob,
        saved_at: new Date().toISOString(),
        sent: true,
        confirm_second: routeBusy && canConfirmSecond && confirmSecond,
      };
    }
    sentRef.current = true;

    try {
      // One request. After an unknown outcome the server has already read the
      // route once; the next try («Повторити», ≥ 1 min later) reads it again.
      const { res, timedOut } = await sendAct(d);
      if (!res) {
        setResult(errorView(timedOut ? "timeout" : "network"));
        return;
      }
      const b = res.body;
      if (b.error === "route_has_moving_today" && Array.isArray(b.existing)) {
        setRouteToday(b.existing as RouteMoveInfo[]);
        setCanConfirmSecond(!!b.can_confirm);
        setConfirmSecond(false);
      }
      if (res.status === 200 && b.ok) {
        setResult({
          kind: "success",
          act_code: String(b.act_code ?? ""),
          moving_id: (b.moving_id as number | null) ?? null,
          dry_run: !!b.dry_run,
          telegram: b.telegram as ActResult["telegram"],
          total_qty: Number(b.total_qty ?? total),
          positions: Number(b.positions ?? chosen.length),
          created_at: String(b.created_at ?? new Date().toISOString()),
        });
        return;
      }
      setResult({
        ...errorView(String(b.error ?? "")),
        act_id: typeof b.act_id === "string" ? b.act_id : undefined,
        actStatus: typeof b.status === "string" ? b.status : undefined,
      });
    } finally {
      setSubmitting(false);
    }
  }, [selected, photo, chosen, submitting, total, routeBusy, canConfirmSecond, confirmSecond, uid, store, sendAct]);

  /** «Завершити акт»: the unfinished act from the phone goes out again with ITS id. */
  const resumeDraft = useCallback(() => {
    if (!orphanDraft || submitting) return;
    draftRef.current = orphanDraft;
    setOrphanDraft(null);
    void submit();
  }, [orphanDraft, submitting, submit]);

  const dropDraft = useCallback(async () => {
    if (!orphanDraft) return;
    await deleteWriteoffDraft(orphanDraft.uid);
    setOrphanDraft(null);
  }, [orphanDraft]);

  /**
   * «Скасувати й змінити»: a failed act (Poster rejected it) is cancelled on
   * the server, the form keeps positions and photo and gets a NEW submission
   * id, so the next «Підтвердити» is a different act.
   */
  const cancelAndEdit = useCallback(async () => {
    if (!result?.act_id || cancelling) return;
    setCancelling(true);
    try {
      const res = await fetch(`/api/writeoff/${result.act_id}/cancel`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !body.ok) {
        setResult((prev) =>
          prev ? { ...prev, text: "Не вдалося скасувати акт. Спробуйте «Повторити» або перевірте «Мої акти»." } : prev,
        );
        return;
      }
      csidRef.current = crypto.randomUUID();
      sentRef.current = false;
      draftRef.current = null;
      if (uid) void deleteWriteoffDraft(uid);
      setResult(null);
      setNotice("Попередній акт скасовано. Перевірте позиції й надішліть знову.");
      setStep("select");
      window.scrollTo({ top: 0 });
    } catch {
      setResult((prev) => (prev ? { ...prev, text: "Немає зв'язку. Акт не скасовано — спробуйте ще раз." } : prev));
    } finally {
      setCancelling(false);
    }
  }, [result, cancelling, uid]);

  const resetForNew = useCallback(() => {
    setQty({});
    setPhoto(null);
    setPhotoError(null);
    setResult(null);
    setNotice(null);
    csidRef.current = crypto.randomUUID();
    sentRef.current = false;
    draftRef.current = null;
    setStep("select");
    if (selected != null) void loadCatalog(selected);
    window.scrollTo({ top: 0 });
  }, [selected, loadCatalog]);

  // ---------------------------------------------------------------- render --

  const header = (
    <Header
      subtitle={step === "confirm" ? "Перевірте акт" : "Списання хлібу"}
      back={
        step === "confirm"
          ? { href: "/products-menu/writeoff", label: "Змінити позиції", onClick: () => setStep("select") }
          : { href: "/products-menu", label: "Продукція магазину" }
      }
    />
  );

  if (loadError && !categories) {
    return (
      <>
        {header}
        <div className="callout callout-danger">
          <AlertTriangleIcon size={18} className="callout-icon" />
          <div className="flex-1">
            <span className="callout-title">{loadError}</span>
            <button
              type="button"
              className="btn-ghost mt-2 !h-10 w-full"
              onClick={() => (selected != null ? void loadCatalog(selected) : window.location.reload())}
            >
              Спробувати ще раз
            </button>
          </div>
        </div>
      </>
    );
  }
  if (stores == null) {
    return (
      <>
        {header}
        <p className="px-1 text-body text-ink-500">Завантаження…</p>
      </>
    );
  }
  if (stores.length === 0) {
    return (
      <>
        {header}
        <p className="card p-4 text-body text-ink-700">До вашого профілю не прикріплено жодного магазину.</p>
      </>
    );
  }

  // ---------------------------------------------------------- C · result --
  if (step === "result" && result) {
    return (
      <>
        {header}
        {result.kind === "checking" ? (
          <div className="callout callout-info">
            <RefreshIcon size={18} className="callout-icon animate-spin" />
            <div>
              <span className="callout-title">{result.title}</span>
              {result.text}
            </div>
          </div>
        ) : result.kind === "success" ? (
          <>
            <div className="card mb-3 p-5 text-center animate-fade-up">
              <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-success-soft text-success">
                <CheckIcon size={28} strokeWidth={2.25} />
              </div>
              <div className="font-display text-title text-ink-900">
                {result.dry_run ? "Сухий прогін пройдено" : "Акт проведено"}
              </div>
              <p className="mt-1 text-body text-ink-700">
                {result.total_qty} шт · {result.positions} {positionsWord(result.positions ?? 0)} ·{" "}
                {result.created_at ? kyivTime(result.created_at) : ""}
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2 text-left">
                <div className="rounded-app bg-elev2 px-3 py-2">
                  <div className="text-[12px] text-ink-500">Код акта</div>
                  <div className="font-mono text-[14px] font-semibold text-ink-900">{result.act_code}</div>
                </div>
                <div className="rounded-app bg-elev2 px-3 py-2">
                  <div className="text-[12px] text-ink-500">Poster</div>
                  <div className="text-[14px] font-semibold text-ink-900">
                    {result.dry_run ? "не записано" : result.moving_id != null ? `#${result.moving_id}` : "—"}
                  </div>
                </div>
              </div>
              {result.dry_run ? (
                <span className="pill mt-3 bg-warning-soft text-warning">Сухий прогін — у Poster нічого не записано</span>
              ) : result.telegram === "sent" ? (
                <span className="pill mt-3 bg-success-soft text-success">
                  <CheckIcon size={13} strokeWidth={2.5} />
                  Надіслано в групу звіту
                </span>
              ) : result.telegram === "failed" ? (
                <span className="pill mt-3 bg-warning-soft text-warning">Групу звіту повідомимо пізніше</span>
              ) : null}
            </div>
            <div className="flex gap-2.5">
              <Link href="/products-menu/writeoff/history" className="btn-ghost flex-1">
                Мої акти
              </Link>
              <button type="button" className="btn-primary flex-1" onClick={resetForNew}>
                Нове списання
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="callout callout-danger mb-3 animate-fade-up">
              <XIcon size={18} className="callout-icon" />
              <div className="flex-1">
                <span className="callout-title">{result.title}</span>
                {result.text}
                {result.canRetry ? (
                  <button
                    type="button"
                    className="btn-danger mt-2.5 !h-10 w-full"
                    disabled={submitting}
                    onClick={() => void submit()}
                  >
                    Повторити
                  </button>
                ) : null}
                {result.actStatus === "failed" && result.act_id ? (
                  <button
                    type="button"
                    className="btn-ghost mt-2 !h-10 w-full"
                    disabled={submitting || cancelling}
                    onClick={() => void cancelAndEdit()}
                  >
                    {cancelling ? "Скасовуємо…" : "Скасувати й змінити позиції"}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="flex gap-2.5">
              <Link href="/products-menu/writeoff/history" className="btn-ghost flex-1">
                Мої акти
              </Link>
              {!result.canRetry ? (
                <button type="button" className="btn-ghost flex-1" onClick={() => setStep("select")}>
                  До позицій
                </button>
              ) : null}
            </div>
          </>
        )}
      </>
    );
  }

  // --------------------------------------------------------- B · confirm --
  if (step === "confirm") {
    const first = today[0];
    return (
      <div className="pb-[calc(var(--bottom-bar-h)+40px)]">
        {header}
        <div className="card mb-3 p-4">
          <div className="grid grid-cols-[80px_1fr] gap-y-1.5 text-[13px]">
            <span className="text-ink-500">Магазин</span>
            <span className="font-semibold text-ink-900">{store?.name}</span>
            <span className="text-ink-500">Дата</span>
            <span className="text-ink-900">{kyivDateTime(new Date().toISOString())}</span>
            <span className="text-ink-500">Куди</span>
            <span className="text-ink-900">склад «Списання ХЛІБА»</span>
          </div>
        </div>

        {first ? (
          <div className="callout callout-warning mb-3">
            <AlertTriangleIcon size={18} className="callout-icon" />
            <div>
              <span className="callout-title">
                {today.length === 1 ? "Друге списання за день" : `${today.length + 1}-е списання за день`}
              </span>
              Перше було о {kyivTime(first.created_at)} ({first.total_qty} шт). Якщо це той самий хліб — натисніть
              «Змінити».
            </div>
          </div>
        ) : null}

        <div className="card mb-3 p-4">
          <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-ink-500">Позиції</div>
          <div className="divide-y divide-ink-300/20 text-[14px]">
            {chosen.map((it) => {
              const over = it.left != null && it.num > (it.left as number);
              return (
                <div key={it.product_id} className="flex justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <div className="font-medium text-ink-900">{it.name}</div>
                    {over ? (
                      <div className="text-[12px] font-medium text-warning">більше залишку ({it.left} шт)</div>
                    ) : null}
                  </div>
                  <b className="flex-shrink-0 text-ink-900">{it.num} шт</b>
                </div>
              );
            })}
            <div className="flex justify-between pt-2.5">
              <span className="font-display text-[15px] font-bold text-ink-900">Разом</span>
              <span className="font-display text-[15px] font-bold text-ink-900">{total} шт</span>
            </div>
          </div>
        </div>

        {photo ? (
          <div className="card mb-3 p-3">
            <div className="mb-2 px-1 text-[11px] font-bold uppercase tracking-wide text-ink-500">Фото</div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.dataUrl} alt="Фото списання" className="max-h-64 w-full rounded-app object-cover" />
          </div>
        ) : null}

        <div className="bottom-action-bar">
          <div className="mx-auto w-full max-w-md">
            <div className="flex gap-2.5">
              <button type="button" className="btn-back" onClick={() => setStep("select")}>
                Змінити
              </button>
              <button type="button" className="btn-primary flex-1" disabled={submitting} onClick={() => void submit()}>
                Підтвердити
              </button>
            </div>
            <p className="mt-2 text-center text-[12px] text-ink-500">Після підтвердження акт одразу проводиться в Poster</p>
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------- A · select --
  const last = today[today.length - 1];
  const todayTotal = today.reduce((acc, a) => acc + a.total_qty, 0);
  return (
    <div className="pb-[calc(var(--bottom-bar-h)+40px)]">
      {header}

      {notice ? (
        <div className="callout callout-info mb-3">
          <InfoIcon size={18} className="callout-icon" />
          <div className="flex-1">{notice}</div>
        </div>
      ) : null}

      {orphanDraft ? (
        <div className="callout callout-warning mb-3" data-testid="writeoff-draft">
          <AlertTriangleIcon size={18} className="callout-icon" />
          <div className="flex-1">
            {isDraftStale(orphanDraft, new Date()) ? (
              <>
                <span className="callout-title">Незавершений акт від {kyivDateTime(orphanDraft.saved_at)}</span>
                {orphanDraft.store_name} · {orphanDraft.total_qty} шт. Відповіді від сервера тоді не було. Перевірте
                «Мої акти»: якщо акта там немає — створіть новий сьогодні. Акт минулого дня з телефона не надсилається.
                <button type="button" className="btn-ghost mt-2.5 !h-10 w-full" onClick={() => void dropDraft()}>
                  Видалити з телефона
                </button>
              </>
            ) : (
              <>
                <span className="callout-title">Незавершений акт о {kyivTime(orphanDraft.saved_at)}</span>
                {orphanDraft.store_name} · {orphanDraft.total_qty} шт ·{" "}
                {orphanDraft.items.length} {positionsWord(orphanDraft.items.length)}. Зв&apos;язок обірвався під час
                відправки. Натисніть «Завершити акт» — спершу перевіримо, чи акт уже є, двічі він не проведеться.
                <div className="mt-2.5 flex gap-2">
                  <button
                    type="button"
                    className="btn-ghost !h-10 flex-1"
                    disabled={submitting}
                    onClick={() => void dropDraft()}
                  >
                    Видалити
                  </button>
                  <button
                    type="button"
                    className="btn-primary !h-10 flex-1"
                    disabled={submitting}
                    onClick={resumeDraft}
                  >
                    Завершити акт
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {stores.length > 1 ? (
        <div className="mb-3 flex flex-wrap gap-2">
          {stores.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                if (s.id !== selected) {
                  touch();
                  setSelected(s.id);
                }
              }}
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
      ) : null}

      {selected == null ? (
        <p className="card p-4 text-body text-ink-700">Оберіть магазин, у якому списуєте хліб.</p>
      ) : catalogLoading && !categories ? (
        <p className="px-1 text-body text-ink-500">Завантаження каталогу…</p>
      ) : (
        <>
          {last ? (
            <div className="callout callout-info mb-3">
              <InfoIcon size={18} className="callout-icon" />
              <div>
                <b className="font-semibold text-brand-600">
                  Сьогодні вже {today.length} {actsWord(today.length)}
                </b>{" "}
                · останній о {kyivTime(last.created_at)} · {todayTotal} шт
              </div>
            </div>
          ) : null}

          {leftStatus === "chain_error" ? (
            <div className="callout callout-danger mb-3">
              <AlertTriangleIcon size={18} className="callout-icon" />
              <div>
                <span className="callout-title">{ERROR_TEXT[chainError ?? ""]?.title ?? "Магазин не зіставлено з Poster"}</span>
                {ERROR_TEXT[chainError ?? ""]?.text ?? "Списання для цього магазину зараз неможливе. Зверніться до адміністратора."}
              </div>
            </div>
          ) : leftStatus === "ok" && routeBusy ? (
            <div className="callout callout-danger mb-3">
              <AlertTriangleIcon size={18} className="callout-icon" />
              <div className="flex-1">
                <span className="callout-title">Сьогодні вже є списання в Poster</span>
                {(routeToday ?? []).map((m) => (
                  <div key={m.moving_id}>
                    №{m.moving_id} о {m.time} · {m.qty} шт · {m.act_code ? `акт ${m.act_code}` : "внесено вручну в Poster"}
                  </div>
                ))}
                {canConfirmSecond ? (
                  <label className="mt-2 flex items-center gap-2 font-semibold">
                    <input
                      type="checkbox"
                      checked={confirmSecond}
                      onChange={(e) => setConfirmSecond(e.target.checked)}
                    />
                    Підтверджую друге списання за день (це інший хліб)
                  </label>
                ) : (
                  <div className="mt-1">Друге списання за день — тільки через адміністратора.</div>
                )}
              </div>
            </div>
          ) : leftStatus !== "ok" ? (
            <div className="callout callout-danger mb-3">
              <AlertTriangleIcon size={18} className="callout-icon" />
              <div>
                <span className="callout-title">Poster зараз недоступний</span>
                Перевірити склад і залишки не вдалося, тому провести акт зараз не можна.{" "}
                <button type="button" className="link" onClick={() => selected != null && void loadCatalog(selected)}>
                  Спробувати ще раз
                </button>
              </div>
            </div>
          ) : null}

          {(categories ?? []).map((cat) => {
            const isOpen = openCats.has(cat.category_id);
            const picked = cat.items.filter((i) => (qty[i.product_id] ?? 0) > 0);
            const pickedQty = picked.reduce((acc, i) => acc + (qty[i.product_id] ?? 0), 0);
            return (
              <div key={cat.category_id} className="card mb-3 overflow-hidden">
                <button
                  type="button"
                  onClick={() => toggleCat(cat.category_id)}
                  className="flex min-h-[48px] w-full items-center justify-between gap-2 px-4 py-3 text-left"
                  aria-expanded={isOpen}
                >
                  <span className="text-[13px] font-bold uppercase tracking-wide text-ink-700">{cat.category_name}</span>
                  <span className="flex flex-shrink-0 items-center gap-2">
                    {picked.length > 0 ? (
                      <span className="pill bg-brand-50 text-brand-600">
                        {picked.length} поз. · {pickedQty} шт
                      </span>
                    ) : (
                      <span className="pill bg-elev2 text-ink-700">{cat.items.length}</span>
                    )}
                    <ChevronDownIcon
                      size={18}
                      className={`text-ink-500 transition-transform ${isOpen ? "rotate-180" : ""}`}
                    />
                  </span>
                </button>
                {isOpen ? (
                  <div className="border-t border-ink-300/15 px-3 pb-2 pt-1">
                    {cat.items.map((item) => (
                      <WriteoffStepper
                        key={item.product_id}
                        item={item}
                        value={qty[item.product_id] ?? 0}
                        onChange={(v) => setItemQty(item.product_id, v)}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}

          <div className="card mb-3 p-3">
            <div className="mb-2 flex items-baseline justify-between px-1">
              <span className="text-[11px] font-bold uppercase tracking-wide text-ink-500">Фото списання</span>
              <span className="text-[12px] text-ink-500">обовʼязково</span>
            </div>
            {photo ? (
              <div className="flex items-center gap-3">
                <div className="relative h-16 w-16 flex-shrink-0 overflow-hidden rounded-app">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={photo.dataUrl} alt="Фото списання" className="h-full w-full object-cover" />
                  <span className="absolute bottom-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-success text-white">
                    <CheckIcon size={12} strokeWidth={3} />
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-semibold text-ink-900">Фото додано</div>
                  <div className="text-[12px] text-ink-500">весь хліб на лотку має бути видно</div>
                </div>
                <button type="button" className="link" disabled={photoBusy} onClick={() => cameraRef.current?.click()}>
                  Перезняти
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={photoBusy}
                onClick={() => cameraRef.current?.click()}
                className="flex w-full items-center gap-3 rounded-app border-[1.5px] border-dashed border-ink-300 bg-elev p-3 text-left disabled:opacity-60"
              >
                <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                  <CameraIcon size={22} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold text-ink-900">
                    {photoBusy ? "Обробка…" : "Сфотографувати"}
                  </span>
                  <span className="block text-meta text-ink-500">Один знімок усього хліба, що списуєте</span>
                </span>
              </button>
            )}
            {photoError ? <p className="mt-2 px-1 text-meta text-danger">{photoError}</p> : null}
            <input
              ref={cameraRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => void onPhotoFile(e.target.files?.[0])}
            />
          </div>

          <div className="px-1">
            <Link href="/products-menu/writeoff/history" className="link">
              Мої акти
              <ChevronRightIcon size={16} />
            </Link>
          </div>
        </>
      )}

      <div className="bottom-action-bar">
        <div className="mx-auto w-full max-w-md">
          <p className="mb-2 px-1 text-[12px] text-ink-500">
            {chosen.length === 0
              ? "Оберіть позиції та додайте фото"
              : !photo
                ? `Разом: ${chosen.length} ${positionsWord(chosen.length)} · ${total} шт · додайте фото`
                : `Разом: ${chosen.length} ${positionsWord(chosen.length)} · ${total} шт → «Списання ХЛІБА»`}
            {overStock.length > 0 ? (
              <span className="text-warning"> · більше залишку: {overStock.length}</span>
            ) : null}
          </p>
          <button
            type="button"
            className="btn-primary w-full"
            disabled={!canContinue}
            onClick={() => {
              setStep("confirm");
              window.scrollTo({ top: 0 });
            }}
          >
            Далі
          </button>
        </div>
      </div>
    </div>
  );
}

function WriteoffStepper({ item, value, onChange }: { item: Item; value: number; onChange: (v: number) => void }) {
  const over = item.left != null && value > item.left;
  const blocked = !!item.blocked;
  return (
    <div className="flex items-center justify-between py-1.5">
      <div className="min-w-0 pr-2">
        <div className={`text-[13px] ${value > 0 ? "font-semibold text-ink-900" : "text-ink-700"}`}>{item.name}</div>
        {blocked ? (
          <div className="text-[12px] font-medium text-danger">
            {item.blocked === "unit_not_pieces" ? "облік не в штуках — не списується" : "немає на складі магазину"}
          </div>
        ) : over ? (
          <div className="flex items-center gap-1 text-[12px] font-medium text-warning">
            <AlertTriangleIcon size={13} strokeWidth={2} />
            більше залишку ({item.left} шт)
          </div>
        ) : item.left != null ? (
          <div className="text-[12px] text-ink-500">залишок {item.left} шт</div>
        ) : null}
      </div>
      <div className="flex flex-shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => onChange(value - 1)}
          disabled={value <= 0}
          className="flex h-8 w-8 items-center justify-center rounded-app border border-ink-300/40 text-[18px] text-ink-700 active:scale-90 disabled:opacity-40"
          aria-label={`менше: ${item.name}`}
        >
          −
        </button>
        <input
          inputMode="numeric"
          value={value === 0 ? "" : String(value)}
          onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, "")) || 0)}
          disabled={blocked}
          placeholder="0"
          aria-label={`кількість: ${item.name}`}
          className={`h-8 w-12 rounded-app border text-center text-input font-semibold text-ink-900 ${
            over ? "border-warning bg-warning-soft" : "border-ink-300/40 bg-bg"
          }`}
        />
        <button
          type="button"
          onClick={() => onChange(value + 1)}
          disabled={blocked}
          className="flex h-8 w-8 items-center justify-center rounded-app border border-ink-300/40 text-[18px] text-ink-700 active:scale-90 disabled:opacity-40"
          aria-label={`більше: ${item.name}`}
        >
          +
        </button>
        {/* Always pieces: Poster's product card says "kg" (item weight), see WRITEOFF_UNIT. */}
        <span className="w-6 text-[11px] text-ink-500">шт</span>
      </div>
    </div>
  );
}
