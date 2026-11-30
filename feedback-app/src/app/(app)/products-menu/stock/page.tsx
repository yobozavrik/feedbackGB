import { Header } from "@/components/Header";
import { StockView } from "@/components/StockView";

export const dynamic = "force-dynamic";

/**
 * «Залишки» — live product stock for the seller's own store(s). Data comes from
 * Poster (read-only) via /api/stock/*; access is restricted to stores the seller
 * is attached to. A daily 15:00 snapshot is persisted by /api/cron/stock-snapshot.
 */
export default function StockPage() {
  return (
    <main className="relative">
      <Header subtitle="Залишки" back={{ href: "/products-menu", label: "Продукція магазину" }} />

      <p className="mb-4 px-1 text-body text-ink-700">
        Залишки готової продукції по ваших магазинах, розбивка по категоріях, у
        шт/кг. Щоденний зріз о 15:00 (Київ); кнопка «Оновити» дає поточні дані.
      </p>

      <StockView />
    </main>
  );
}
