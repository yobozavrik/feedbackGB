# Реализация: вкладка «Залишки» (остатки по своему магазину, срез 15:00)

**Дата:** 2026-11-30
**Ветка:** `feature/seller-stock-and-supply`
**Статус:** реализовано (read-only Poster), требует env для продакшена

> **Обновление (2026-11-30, позже):** остатки — **только on-demand**. Крон 15:00, таблица `stock_snapshots` и миграция 060 **удалены** (продавец сам открывает вкладку и скачивает PDF в любой момент). Разделы 5 и 7 ниже про крон/снимок больше не актуальны; пункт go-live про миграцию 060 снят. Исторические снимки по дням при необходимости можно вернуть отдельно.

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

## 8. PDF-выгрузка (реализовано)
- Кнопка «⬇ Завантажити PDF» во вкладке → `GET /api/stock/report?store_id=<id>`.
- Генерация: `pdf-lib` + `@pdf-lib/fontkit`, шрифт **DejaVu Sans** (с кириллицей) из `public/fonts/*.ttf` (встроен, без зависимости от Google). Файл: `feedback-app/src/lib/stockPdf.ts`.
- Содержимое: заголовок (магазин), срез (дата/время Киев), разбивка по категориям, строки «назва → кількість (шт/кг)», пагинация, футер. Текст санитизируется под набор глифов шрифта (эмодзи отбрасываются).
- **Доступ к PDF — та же проверка, что и к снапшоту**: продавец только по своему магазину (чужой `store_id` → `403`), админ — любой.

## 9. Сверка Poster (live, 2026-11-30) и матрица доступа

**Живая read-only проверка полей (боевой токен, без записи):**
- `access.getSpots` → `spot_id`, `spot_name`, `storages[].storage_id` ✓ (25 точек, по 1 складу).
- `menu.getProducts` → 362 позиции; поля `product_id`, `product_name`, `menu_category_id`, `ingredient_id`, `type` (2/3) ✓.
- `menu.getCategories` → 31 категория; `category_id`, `category_name`, `sort_order` ✓.
- `storage.getStorageLeftovers(storage_id, zero_leftovers=true)` → `ingredient_id`, `ingredient_unit`, `storage_ingredient_left` ✓ (пример: склад 3 → 975 строк). Сшивка `product.ingredient_id → leftover.ingredient_id` подтверждена.

**Матрица доступа (строго раздельно):**
| Роль | `/api/stock/stores` | `/api/stock/snapshot?store_id` и `/report` |
|---|---|---|
| Продавец | только его магазины (домашний + активные замены) | только его `store_id`; любой другой → **403** |
| Админ / супер-админ | все магазины | любой `store_id` |
| Без сессии | 401 | 401 |

Разделение обеспечивается на сервере: роль берётся из подписанной сессии (`verifySession`), список магазинов продавца — `getSellerStores` (`users.store_id` ∪ активные `seller_store_permissions`). Клиент показывает только разрешённые магазины.

## 10. Ограничения / следующий шаг
- `menu.getProducts` берётся одним вызовом (362 поз. < 500); при росте номенклатуры — добавить пагинацию.
- Вкладка показывает живой срез; при желании можно переключить на чтение персистентного 15:00-снимка из `stock_snapshots`.

*Сборка `next build` проходит. Движок PDF (кириллица) проверен локально; рантайм на Vercel использует `POSTER_TOKEN` из env.*
