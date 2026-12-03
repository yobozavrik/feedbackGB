import { Header } from "@/components/Header";
import { WriteoffHistory } from "@/components/WriteoffHistory";

export const dynamic = "force-dynamic";

/** «Мої акти» — bread write-off acts of this account for the last 30 days. */
export default function WriteoffHistoryPage() {
  return (
    <main className="relative">
      <Header subtitle="Мої акти" back={{ href: "/products-menu/writeoff", label: "Списання хлібу" }} />
      <WriteoffHistory />
    </main>
  );
}
