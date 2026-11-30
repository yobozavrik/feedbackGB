import { Header } from "@/components/Header";
import Link from "next/link";

export const dynamic = "force-dynamic";

/**
 * «Списання хлібу» — dry-run stub. UI shell only, no Poster calls.
 * On confirm (later phase) a moving is created: store storage → «Списання хліб».
 */
export default function WriteoffStubPage() {
  return (
    <main className="relative">
      <Header subtitle="Списання хлібу" back={{ href: "/products-menu", label: "Продукція магазину" }} />

      <div className="mb-4 rounded-card border border-amber-300/40 bg-amber-50/60 p-3 text-[12px] text-amber-800">
        🧪 Сухий запуск — макет екрана. Запис у Poster ще не підключений.
      </div>

      <p className="mb-4 px-1 text-body text-ink-700">
        Оберіть позиції з категорій «Крафтовий хліб» і «Пиріжечки», проставте
        кількість і підтвердьте. Створиться переміщення зі складу магазину на
        склад «Списання хліб».
      </p>

      <div className="rounded-card border border-ink-300/20 bg-elev p-4 shadow-soft opacity-80">
        <div className="mb-2 text-[11px] font-bold uppercase text-ink-500">🍞 Крафтовий хліб</div>
        <QtyRow name="Батон нарізний" qty="3" />
        <QtyRow name="Хліб Француз" qty="1" />
        <div className="mb-2 mt-3 text-[11px] font-bold uppercase text-ink-500">🥟 Пиріжечки</div>
        <QtyRow name="Пиріжок з вишнею" qty="5" />
        <QtyRow name="Пиріжок з мʼясом" qty="2" />
      </div>

      <div className="mt-4 rounded-card border border-ink-300/20 bg-elev2 p-3 text-[13px] text-ink-700">
        Разом: 4 позиції · 11 шт · <span className="font-semibold">Клуб → склад «Списання хліб»</span>
      </div>

      <button
        type="button"
        disabled
        className="mt-5 w-full cursor-not-allowed rounded-card bg-ink-300/30 py-3 text-center font-display font-bold text-ink-500"
      >
        Підтвердити списання (скоро)
      </button>

      <div className="mt-8 px-1 text-[12px] text-ink-500">
        <Link href="/products-menu" className="font-medium text-ink-700 underline">
          ← До «Продукція магазину»
        </Link>
      </div>
    </main>
  );
}

function QtyRow({ name, qty }: { name: string; qty: string }) {
  return (
    <div className="flex items-center justify-between py-1.5 text-[13px]">
      <span className="text-ink-700">{name}</span>
      <span className="flex h-7 w-12 items-center justify-center rounded-app border border-ink-300/40 font-bold text-ink-900">
        {qty}
      </span>
    </div>
  );
}
