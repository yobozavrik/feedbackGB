import { Header } from "@/components/Header";
import { StockView } from "@/components/StockView";
import { isStockLiveEnabled } from "@/lib/stockAccess";

export const dynamic = "force-dynamic";

/**
 * «Залишки» — the official daily cut at 15:00 (Kyiv) for the seller's own
 * store(s), stored and downloadable as PDF. A seller on replacement picks the
 * store they are at. Live stock is parked behind a stub (STOCK_LIVE_ENABLED).
 */
export default function StockPage() {
  return (
    <main className="relative">
      <Header subtitle="Залишки" back={{ href: "/products-menu", label: "Продукція магазину" }} />

      <p className="mb-4 px-1 text-body text-ink-700">
        Щодня о 15:00 фіксуємо залишки готової продукції по ваших магазинах —
        по категоріях, у шт/кг. Оберіть магазин і завантажте PDF.
      </p>

      <StockView liveEnabled={isStockLiveEnabled()} />
    </main>
  );
}
