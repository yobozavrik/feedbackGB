import { Header } from "@/components/Header";
import { PriorityCard } from "@/components/CategoryGrid";
import { getCategory } from "@/lib/categories";
import { ChevronRightIcon } from "@/components/icons";
import Link from "next/link";
import { cookies } from "next/headers";
import { SESSION_COOKIE, isAdminTier, verifySession } from "@/lib/session";
import { writeoffAllowedFor } from "@/lib/writeoffRuntime";

export const dynamic = "force-dynamic";

/** Store-action entries under «Продукція магазину» (dry run — stub pages). */
const STORE_ACTIONS = [
  {
    href: "/products-menu/stock",
    emoji: "📦",
    tint: "bg-cat-missing",
    title: "Залишки",
    subtitle: "Зріз о 15:00 · PDF",
  },
  {
    href: "/products-menu/writeoff",
    emoji: "🗑️",
    tint: "bg-cat-supply",
    title: "Списання хлібу",
    subtitle: "Крафтовий хліб + пиріжечки · з фото",
  },
  {
    href: "/products-menu/supply",
    emoji: "🧾",
    tint: "bg-cat-hr",
    title: "Постачання",
    subtitle: "Фото накладної + акт",
  },
] as const;

function ActionCard({
  href,
  emoji,
  tint,
  title,
  subtitle,
}: (typeof STORE_ACTIONS)[number]) {
  return (
    <Link
      href={href}
      className="group relative flex min-h-[80px] items-center rounded-card border border-ink-300/20 bg-elev p-4 shadow-soft transition-all duration-200 active:scale-[0.985] active:bg-elev2 [@media(hover:hover)]:hover:-translate-y-0.5"
    >
      <div className="relative flex w-full items-center gap-4">
        <div
          className={`flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-[14px] ${tint} text-[26px] leading-none`}
        >
          {emoji}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-[17px] font-bold leading-tight text-ink-900">
            {title}
          </h3>
          <p className="mt-0.5 text-body leading-snug text-ink-700">{subtitle}</p>
        </div>
        <ChevronRightIcon size={20} className="flex-shrink-0 text-ink-500" />
      </div>
    </Link>
  );
}

export default async function ProductsMenuPage() {
  const missing = getCategory("missing_item");
  const overstock = getCategory("overstock");
  const defect = getCategory("defect");

  const categories = [missing, overstock, defect].filter(Boolean);
  // Tile visibility only (cookie role); the API re-reads the role from the DB.
  const sess = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  const writeoffVisible = writeoffAllowedFor(isAdminTier(sess?.role));

  return (
    <main className="relative">
      <Header subtitle="Продукція магазину" back={{ href: "/", label: "Назад" }} />

      <h2 className="mb-4 px-1 font-display text-[15px] font-semibold text-ink-900">
        Обери категорію проблеми
      </h2>

      <div className="space-y-3">
        {categories.map((c, idx) => (
          // c is non-null because we filtered Boolean
          <PriorityCard key={c!.id} c={c!} idx={idx} />
        ))}
      </div>

      <h2 className="mb-4 mt-8 px-1 font-display text-[15px] font-semibold text-ink-900">
        Дії магазину
      </h2>

      <div className="space-y-3">
        {STORE_ACTIONS.filter((a) => a.href !== "/products-menu/writeoff" || writeoffVisible).map((a) => (
          <ActionCard key={a.href} {...a} />
        ))}
      </div>

      <div className="mt-8 flex items-center justify-between px-1 text-[12px] text-ink-500">
        <span>v1 • Галя Балувана</span>
        <Link
          href="/"
          className="rounded-full bg-elev px-3 py-1 font-medium text-ink-700 shadow-soft transition-all hover:bg-elev2 active:scale-95"
        >
          Головна
        </Link>
      </div>
    </main>
  );
}
