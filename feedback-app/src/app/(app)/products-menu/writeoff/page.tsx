import { Header } from "@/components/Header";
import { WriteoffForm } from "@/components/WriteoffForm";

export const dynamic = "force-dynamic";

/**
 * «Списання хлібу» — seller picks items from categories «Крафтовий хліб» (36)
 * and «Пиріжечки» (38), sets quantities and confirms. On confirm a Poster moving
 * is created from the store storage → «Списання ХЛІБА» (storage 54). Access is
 * restricted to the seller's own store(s); idempotent per submission.
 */
export default function WriteoffPage() {
  return (
    <main className="relative">
      <Header subtitle="Списання хлібу" back={{ href: "/products-menu", label: "Продукція магазину" }} />

      <p className="mb-4 px-1 text-body text-ink-700">
        Оберіть позиції з категорій «Крафтовий хліб» і «Пиріжечки», проставте
        кількість і підтвердьте. Створиться переміщення зі складу магазину на
        склад «Списання ХЛІБА».
      </p>

      <WriteoffForm />
    </main>
  );
}
