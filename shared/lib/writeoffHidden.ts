/**
 * «Списання хлібу»: products temporarily parked («заглушка», 2026-12-03).
 * They are not offered in the seller app (catalog + server validation) and not
 * listed in the admin per-product summary. Remove an id to bring it back.
 * Ids are Poster product_id (= categories.products.id).
 */
export const WRITEOFF_HIDDEN_PRODUCT_IDS: ReadonlySet<number> = new Set<number>([
  766, // Хліб "Діжонський" — Крафтовий хліб (36)
  761, // Хліб "Кукурудзяний" — Крафтовий хліб (36)
  1037, // Кекс шоколадний з вишнею шт — Пиріжечки (38)
  1168, // Паска 300г — Пиріжечки (38)
]);

export function isWriteoffProductHidden(productId: number): boolean {
  return WRITEOFF_HIDDEN_PRODUCT_IDS.has(Number(productId));
}
