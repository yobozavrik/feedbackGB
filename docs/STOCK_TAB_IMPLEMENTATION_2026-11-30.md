# Реализация: вкладка «Залишки» (остатки по своему магазину, срез 15:00)

**Дата:** 2026-11-30
**Ветка:** `feature/seller-stock-and-supply`
**Статус:** реализовано (read-only Poster), требует применения миграции и env для продакшена

Суть: продавец открывает «Продукція магазину» → «Залишки» и видит остатки готовой продукции **только по тем магазинам, к которым прикреплён** (домашний + активные замены). Данные тянутся из Poster (только чтение). Ежедневный официальный срез в 15:00 (Киев) сохраняется в БД кроном.

---

## 1. Маршрут продавца
```
Головна → «Продукція магазину» (/products-menu)
         → «Залишки» (/products-menu/stock)
            → GET /api/stock/stores        (мои магазины)
            → обрати магазин (если один — авто)
            → GET /api/stock/snapshot?store_id   (живой срез)
            → список по категоріях: Товар | Кількість (шт/кг)
            → «↻ Оновити», тумблер «показувати нульові залишки»
15:00 Київ → Vercel Cron → /api/cron/stock-snapshot → feedbackgb.stock_snapshots
```

## 2. Что реализовано (файлы)
| Файл | Роль |
|---|---|
| `feedback-app/src/lib/poster.ts` | клиент Poster (read-only, токен только в URL, таймаут 20с) + `getPosterToken()` |
| `feedback-app/src/lib/stock.ts` | сбор снапшота магазина (`buildStoreStockSnapshot`), резолв склада (`resolveStorageId`), права продавца (`getSellerStores`), общий каталог (`loadPosterCatalog`) |
| `feedback-app/src/app/api/stock/stores/route.ts` | `GET` — магазины продавца (домашний+замены); админ — все |
| `feedback-app/src/app/api/stock/snapshot/route.ts` | `GET ?store_id` — живой срез с проверкой доступа к магазину |
| `feedback-app/src/app/api/cron/stock-snapshot/route.ts` | крон 15:00: снапшот по всем магазинам → `replace_stock_snapshot` |
| `feedback-app/src/components/StockView.tsx` | клиентская вкладка (выбор магазина, категории, обновление, нулевые) |
| `feedback-app/src/app/(app)/products-menu/stock/page.tsx` | страница вкладки |
| `feedback-app/vercel.json` | 2 cron-записи (12:00 и 13:00 UTC → Киев 15:00 с учётом DST) |
| `feedback-admin/supabase/060_stock_snapshots.sql` | таблицы `stock_snapshots`/`_lines` + RPC `replace_stock_snapshot` + RLS |

## 3. Механизм остатков (продукты, не ингредиенты)
1. `access.getSpots` → склад (`storage_id`) магазина; если складов не ровно один → статус `storage_unmapped`.
2. `menu.getProducts` → набор **продуктов/техкарт** (не сырьё) + `ingredient_id`, `menu_category_id`.
3. `menu.getCategories` → имена категорий.
4. `storage.getStorageLeftovers(storage_id, zero_leftovers=true)` → остатки по `ingredient_id`.
5. Сшивка: для каждого продукта с `ingredient_id` берём остаток из leftovers по этому `ingredient_id`; единица — `ingredient_unit` (кг/г/л/мл/шт через `formatProductUnitUk`). Группировка по категориям, сортировка по имени.

Сырьё-ингредиенты не попадают по построению: старт идёт от меню продуктов, а не от списка ингредиентов склада.

## 4. Доступ строго по своему магазину
- `getSellerStores()` = `users.store_id` (домашний) ∪ активные `seller_store_permissions` (как в `photo-report-stores`).
- `GET /api/stock/snapshot` отклоняет (`403`) любой `store_id` вне этого набора; админ/супер-админ — любой магазин.
- Клиент показывает только разрешённые магазины; если один — выбирается автоматически.

## 5. Срез 15:00 (крон)
- `vercel.json`: `0 12 * * *` и `0 13 * * *` (UTC) → Киев 15:00; внутри гейт `getKyivClock().hour === 15` (как в daily-report).
- Крон грузит каталог один раз, обходит все магазины (конкурентность 4), пишет через RPC `replace_stock_snapshot` (атомарно: upsert шапки по `(store_id, snapshot_date)` + замена строк).
- Вкладка показывает **живой** срез (всегда актуальный, включая 15:00); персистентный 15:00-снимок хранится для истории/отчёта (PDF — следующий шаг).

## 6. Что нужно для продакшена
1. Применить миграцию `feedback-admin/supabase/060_stock_snapshots.sql` (сначала staging).
2. В env `feedback-app` (Vercel): `POSTER_TOKEN` (уже есть), `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `CRON_SECRET` (как у daily-report).
3. Проверить маппинг склад↔магазин (`feedback-admin/scripts/verify-poster-store-storage-map.mjs`).

## 7. Критерии приёмки
- [ ] Продавец видит только свои магазины; чужой `store_id` → `403`.
- [ ] Остатки сгруппированы по категориям, значения в шт/кг (целые для шт, дробь для веса).
- [ ] Показываются только продукты меню (без сырья-ингредиентов).
- [ ] Тумблер «нульові» скрывает/показывает позиции с 0.
- [ ] «Оновити» перезапрашивает живой срез; видно время среза (Киев).
- [ ] При недоступности Poster — понятная ошибка, без падения.
- [ ] Крон в 15:00 создаёт по строке на магазин в `stock_snapshots` (после миграции).

## 8. Ограничения / следующий шаг
- **PDF** (выгрузка по кнопке) — не входит в этот коммит; делается на базе персистентного снапшота (`@react-pdf/renderer`).
- `menu.getProducts` берётся одним вызовом (до 500 позиций); при росте номенклатуры — добавить пагинацию.
- Вкладка показывает живой срез; при желании можно переключить на чтение персистентного 15:00-снимка из `stock_snapshots`.

*Сборка `next build` проходит. Логика проверена статически; рантайм-проверка — на staging с реальным `POSTER_TOKEN`.*
