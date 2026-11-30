import { Header } from "@/components/Header";
import Link from "next/link";

export const dynamic = "force-dynamic";

/**
 * «Залишки» — dry-run stub. UI shell only, no Poster calls and no real data.
 * Snapshot cron, per-store access and PDF are wired in a later phase.
 */
export default function StockStubPage() {
  return (
    <main className="relative">
      <Header subtitle="Залишки" back={{ href: "/products-menu", label: "Продукція магазину" }} />

      <div className="mb-4 rounded-card border border-amber-300/40 bg-amber-50/60 p-3 text-[12px] text-amber-800">
        🧪 Сухий запуск — макет екрана. Дані Poster і PDF ще не підключені.
      </div>

      <p className="mb-4 px-1 text-body text-ink-700">
        Щоденний зріз залишків готової продукції по ваших магазинах о 15:00,
        розбивка по категоріях, у шт/кг, з вивантаженням у PDF.
      </p>

      <h2 className="mb-3 px-1 font-display text-[15px] font-semibold text-ink-900">
        Оберіть магазин
      </h2>
      <div className="space-y-3">
        <div className="rounded-card border border-ink-300/20 bg-elev p-4 shadow-soft opacity-80">
          <div className="font-display text-[15px] font-bold text-ink-900">Клуб</div>
          <div className="text-[12px] text-ink-500">склад 52 · домашній · зріз 15:00 (приклад)</div>
        </div>
        <div className="rounded-card border border-ink-300/20 bg-elev p-4 shadow-soft opacity-80">
          <div className="font-display text-[15px] font-bold text-ink-900">Проспект</div>
          <div className="text-[12px] text-ink-500">склад 7 · заміна (приклад)</div>
        </div>
      </div>

      <div className="mt-5 rounded-card border border-ink-300/20 bg-elev p-4 shadow-soft opacity-80">
        <div className="mb-2 text-[11px] font-bold uppercase text-ink-500">🍞 Хліб (приклад)</div>
        <Row name="Батон нарізний" qty="18 шт" />
        <Row name="Хліб Француз" qty="7 шт" />
        <div className="mb-2 mt-3 text-[11px] font-bold uppercase text-ink-500">🧁 Торти</div>
        <Row name="Медовик" qty="2.350 кг" />
      </div>

      <button
        type="button"
        disabled
        className="mt-5 w-full cursor-not-allowed rounded-card bg-ink-300/30 py-3 text-center font-display font-bold text-ink-500"
      >
        ⬇ Завантажити PDF (скоро)
      </button>

      <div className="mt-8 px-1 text-[12px] text-ink-500">
        <Link href="/products-menu" className="font-medium text-ink-700 underline">
          ← До «Продукція магазину»
        </Link>
      </div>
    </main>
  );
}

function Row({ name, qty }: { name: string; qty: string }) {
  return (
    <div className="flex items-center justify-between py-1 text-[13px]">
      <span className="text-ink-700">{name}</span>
      <span className="font-bold text-ink-900">{qty}</span>
    </div>
  );
}
