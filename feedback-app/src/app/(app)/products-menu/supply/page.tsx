import { Header } from "@/components/Header";
import Link from "next/link";

export const dynamic = "force-dynamic";

/**
 * «Постачання» — dry-run stub. UI shell only, no uploads and no Poster calls.
 * Flow (later phase): photo + manual lines → admin review → storage.createSupply.
 */
export default function SupplyStubPage() {
  return (
    <main className="relative">
      <Header subtitle="Постачання" back={{ href: "/products-menu", label: "Продукція магазину" }} />

      <div className="mb-4 rounded-card border border-amber-300/40 bg-amber-50/60 p-3 text-[12px] text-amber-800">
        🧪 Сухий запуск — макет екрана. Завантаження фото і запис у Poster ще не підключені.
      </div>

      <p className="mb-4 px-1 text-body text-ink-700">
        Сфотографуйте накладну, вручну додайте позиції (кількість і суму),
        оберіть постачальника і дату. Після перевірки адміністратором акт
        запишеться в Poster як поставка.
      </p>

      <h2 className="mb-2 px-1 font-display text-[15px] font-semibold text-ink-900">Фото накладної</h2>
      <div className="flex gap-3">
        <div className="flex h-20 w-20 items-center justify-center rounded-card border border-ink-300/30 bg-elev2 text-[24px] opacity-80">🖼</div>
        <div className="flex h-20 w-20 items-center justify-center rounded-card border border-dashed border-ink-300/50 bg-elev text-[24px] text-ink-500 opacity-80">＋</div>
      </div>

      <h2 className="mb-2 mt-5 px-1 font-display text-[15px] font-semibold text-ink-900">Позиції</h2>
      <div className="rounded-card border border-ink-300/20 bg-elev p-4 shadow-soft opacity-80">
        <LineRow name="Борошно в/г · тип 1" qty="25 кг" sum="1 250 ₴" />
        <LineRow name="Пакет паперовий · тип 2" qty="500 шт" sum="400 ₴" />
      </div>

      <div className="mt-4 px-1 text-[13px] text-ink-700">
        Постачальник: <span className="font-semibold">ТОВ «Млин»</span> · Дата: 30.11.2026
      </div>

      <button
        type="button"
        disabled
        className="mt-5 w-full cursor-not-allowed rounded-card bg-ink-300/30 py-3 text-center font-display font-bold text-ink-500"
      >
        Надіслати на перевірку (скоро)
      </button>

      <p className="mt-3 px-1 text-[12px] text-ink-500">
        У Poster запишеться лише після підтвердження адміністратором.
      </p>

      <div className="mt-8 px-1 text-[12px] text-ink-500">
        <Link href="/products-menu" className="font-medium text-ink-700 underline">
          ← До «Продукція магазину»
        </Link>
      </div>
    </main>
  );
}

function LineRow({ name, qty, sum }: { name: string; qty: string; sum: string }) {
  return (
    <div className="flex items-center justify-between py-1.5 text-[13px]">
      <span className="text-ink-700">{name}</span>
      <span className="text-right">
        <span className="font-bold text-ink-900">{qty}</span>
        <span className="ml-2 text-ink-500">{sum}</span>
      </span>
    </div>
  );
}
