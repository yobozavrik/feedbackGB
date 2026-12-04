import Link from "next/link";
import { Header } from "@/components/Header";
import { WriteoffForm } from "@/components/WriteoffForm";
import { cookies } from "next/headers";
import { SESSION_COOKIE, isAdminTier, verifySession } from "@/lib/session";
import { writeoffAllowedFor } from "@/lib/writeoffRuntime";

export const dynamic = "force-dynamic";

/**
 * «Списання хлібу» — seller picks items from categories «Крафтовий хліб» (36)
 * and «Пиріжечки» (38), takes one mandatory photo, checks the act and
 * confirms. The server stores the photo, creates a Poster moving store storage
 * → «Списання ХЛІБА» (54) and posts the photo to the report group.
 * The header lives in the form: its back link changes per step.
 */
export default async function WriteoffPage() {
  // Visibility only (cookie role); the API re-reads the role from the DB.
  const sess = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!writeoffAllowedFor(isAdminTier(sess?.role))) {
    return (
      <main className="relative">
        <Header subtitle="Списання хлібу" back={{ href: "/products-menu", label: "Назад" }} />
        <div className="rounded-card border border-ink-300/20 bg-elev p-5 shadow-soft">
          <h2 className="font-display text-[17px] font-bold text-ink-900">Тимчасово вимкнено</h2>
          <p className="mt-2 text-body leading-snug text-ink-700">
            Створення актів списання з апки зараз недоступне. Списуйте хліб як раніше.
          </p>
          <Link href="/products-menu/writeoff/history" className="mt-4 inline-block font-medium text-ink-900 underline">
            Мої акти
          </Link>
        </div>
      </main>
    );
  }
  return (
    <main className="relative">
      <WriteoffForm />
    </main>
  );
}
