# План: «Залишки продуктів» + «Постачання» для апки продавчинь

**Дата:** 2026-11-30
**Ветка:** `feature/seller-stock-and-supply`
**Апка:** `feedback-app` (Telegram Mini App, Next.js 14 App Router)
**Админка:** `feedback-admin` (ревью поставок)
**Статус:** design / план к реализации (код ещё не пишется)

> Решения, зафиксированные на интервью (2026-11-30):
> 1. **Доставка отчёта остатков** — скачивание PDF в веб-апке (крон готовит снапшот в 15:00; продавчиня открывает раздел и скачивает PDF строго по своим магазинам).
> 2. **Охват остатков** — все меню-категории (вся готовая продукция/товары из меню Poster), разбивка по категориям, в шт/кг.
> 3. **Фотофиксация накладной** — фото как вложение/аудит + **ручной ввод** позиций (без OCR в v1).
> 4. **Аппрув поставки** — продавчиня создаёт акт → **админ/технолог проверяет в админке** → по аппруву акт записывается в Poster (`storage.createSupply`).

> **Уточнение по размещению (2026-11-30, по скрину главной):** все новые разделы живут **внутри раздела «Продукція магазину»**, а НЕ отдельными пунктами на главной. Главная не меняется. Карточка «Продукція магазину» перестаёт вести напрямую в поток фидбека и открывает **хаб-подменю** с пунктами: «Повідомити про товар» (существующий поток «мало/багато товару, брак»), **«Залишки»**, **«Списання хлібу»** (см. Модуль C), **«Постачання»**. См. §0.
>
> **Режим «сухой запуск» (v1):** сначала реализуем навигацию и экраны (хаб + 3 раздела) на заглушках/фикстурах, **без реальных write-вызовов Poster** (`createSupply`/`createMoving`) и **без крон-записи остатков**. Проверяем поток, права на магазин, UX и валидации. Реальные методы Poster и маршруты подключаем **после утверждения**.

---

## 0. Размещение в интерфейсе («Продукція магазину» → хаб)

Главная (`feedback-app/src/components/CategoryGrid.tsx`) сейчас: карточка «Продукція магазину» (эмодзи 🛍️) ведёт прямо на `/products-menu`. Меняем так:

- «Продукція магазину» ведёт на **новый хаб** (например `/store-products`) — экран-подменю.
- Хаб содержит карточки:
  1. **Повідомити про товар** → существующий поток (`/products-menu`, «мало/багато товару, брак») — без изменений логики.
  2. **Залишки** → `/store-products/stock` (Модуль A).
  3. **Списання хлібу** → `/store-products/writeoff` (Модуль C, отдельный документ).
  4. **Постачання** → `/store-products/supply` (Модуль B).
- Главный экран, остальные карточки (ремонт, розхідні, фото звіт, показники, HR) и `/products-menu` как таковой — не трогаем. Меняется только назначение ссылки карточки «Продукція магазину» (на хаб) + добавляется страница хаба.
- Все внутренние маршруты модулей из §3.8 / §4.4 переезжают под префикс `/store-products/*` (и `/api/store-products/*` по желанию, либо остаются `/api/stock|supply|writeoff` — на выбор при реализации). Доступ везде — только свои магазины.

```mermaid
flowchart TD
  H["Головна"] --> PM["🛍️ Продукція магазину (хаб)"]
  PM --> F["💬 Повідомити про товар (існуючий потік)"]
  PM --> ST["📦 Залишки (Модуль A)"]
  PM --> WO["🗑️ Списання хлібу (Модуль C)"]
  PM --> SU["🧾 Постачання (Модуль B)"]
```

**Сухой запуск (фазы v1):** (1) хаб + роутинг; (2) экраны Залишки/Списання/Постачання с данными-заглушками; (3) чтение каталога/магазинов — можно реальное (read-only), запись в Poster — выключена; (4) приёмка UX; (5) после утверждения — подключение `createSupply`/`createMoving`, крон остатков и реальных методов.

---

## 1. Цель

Добавить в апку продавчинь два независимых модуля:

- **Модуль A — «Залишки».** Каждый день к 15:00 (Киев) формировать по каждому магазину снимок остатков **готовой продукции/товаров** (не сырья-ингредиентов), разбитый по категориям, в штуках/килограммах. Продавчиня видит и скачивает PDF только по тем магазинам, где работает (домашний + активные замены).
- **Модуль B — «Постачання».** Продавчиня фотографирует бумажную накладную поставщика в веб-апке, вручную переносит позиции в «акт записи постачання», отправляет на проверку. После аппрува админом акт автоматически создаётся в Poster как поставка (`storage.createSupply`), пополняя склад магазина.

Оба модуля переиспользуют уже существующую инфраструктуру проекта (авторизация, права на магазины, клиент Poster, воркфлоу фото-ревью utility-readings, крон, хранилище фото).

---

## 2. Что уже есть в системе (инвентаризация)

### 2.1 Апка продавчинь (`feedback-app`)
- **Авторизация:** Telegram WebApp HMAC + PIN, сессия в cookie (`SESSION_COOKIE`, `verifySession` в `shared/lib/session.ts`). В сессии есть `uid`, `role` (`seller` / `admin` / `super_admin`).
- **Разделы (App Router):** `src/app/(app)/` — `page.tsx` (главная), `feedback/*`, `products-menu`, `my-requests`, `notifications`, `hr-menu/*`, `utility-readings`, `thanks`, `login`.
- **Готовые API-маршруты (пример):**
  - `GET /api/products`, `GET /api/products/categories` — каталог товаров из вью `feedbackgb.v_products` (синхронизирован из Poster).
  - `GET /api/stores`, `GET /api/auth/photo-report-stores` — магазины продавчини (домашний + замены).
  - `GET /api/cron/daily-report` — Vercel Cron, отправляет текстовый отчёт в Telegram (прецедент крона с привязкой к киевскому часу).
  - `GET/POST /api/utility-readings`, `/api/utility-readings/uploads`, `/api/utility-readings/submissions`, `/api/utility-readings/stores` — **полный прецедент** фото-воркфлоу с периодами, ревизиями, ревью и загрузкой фото.

### 2.2 Права продавчини на магазины
Источник истины — `feedbackgb.users.store_id` (домашний магазин) + таблица `feedbackgb.seller_store_permissions` (миграция `030_seller_replacement_stores.sql`): активная строка = `revoked_at is null`. Этот же механизм уже используется в `utility_submissions.source` (`home_store` / `replacement_permission` / `admin`). Будем использовать его один-в-один.

### 2.3 Клиент Poster (в админке, готов к переиспользованию)
- `feedback-admin/src/lib/admin/posterApi.ts` — `posterRequest<T>(method, params, token)`: server-only, токен только в URL, таймаут 20с, ошибки не содержат токена.
- `feedback-admin/src/lib/admin/posterStock.ts` — `getLiveProductStock(productId, token)`: уже решает задачу «остаток продукта по магазинам»:
  - `menu.getProduct` → берём `ingredient_id` продукта (для техкарт остаток лежит на «виртуальном» ингредиенте);
  - `access.getSpots` → список точек со `storages[].storage_id`;
  - `storage.getStorageLeftovers(storage_id)` → ищем строку по `ingredient_id`, берём `storage_ingredient_left` и `ingredient_unit`;
  - ограниченная конкурентность (5), аккуратная обработка статусов (`stock_row_missing`, `storage_mapping_missing_or_ambiguous`, `poster_unavailable`).
- `feedback-admin/src/lib/admin/posterSupplySync.ts` — чтение поставок из Poster (прецедент работы с `storage.getSupplies`/`getSupply`).

### 2.4 Маппинг магазин → склад Poster
Снимок зафиксирован в `feedback-admin/docs/POSTER_STORE_STORAGE_REFERENCE_2026-09-29.md`: 26 активных точек, у каждой ровно один склад (пример: Клуб — магазин 18, склад 52). Источник связи — `access.getSpots[].storages[].storage_id`. Перепроверка — `node scripts/verify-poster-store-storage-map.mjs`. Это **текущий** снимок, не история; для дат в прошлом нельзя применять без сверки.

### 2.5 Схема-шаблон для воркфлоу с ревью
`feedback-admin/supabase/056_utility_readings.sql` (+ 057, 058) — зрелый образец: таблицы `utility_periods`, `utility_submissions`, `utility_uploads`, `utility_photos`, `utility_delivery_jobs`, `utility_events`; RPC `submit_utility_photos`, `review_utility_submission`, `claim_utility_delivery_job`; идемпотентность по `client_submission_id`, ревизии, `superseded_at`, advisory-локи, RLS + гранты только `service_role`, приватный Storage-bucket. **Модуль B будет точной калькой этого паттерна.**

### 2.6 Чего ещё нет
- **Нет PDF-генерации** — ни в `feedback-app`, ни в `feedback-admin` (нет `pdfkit`/`pdfmake`/`@react-pdf/renderer`/puppeteer). Это новая возможность — см. §3.5.
- Нет клиента Poster в `feedback-app` (есть только в админке) — вынесем общий модуль.
- Нет снапшот-таблицы остатков и раздела «Постачання».

### 2.7 База данных: схемы и именование
- Схема приложения: `feedbackgb.*` (users, v_products, v_stores, seller_store_permissions…).
- Точки/склады: `categories.spots(spot_id)`, `categories.storages`.
- Миграции лежат в `feedback-admin/supabase/`, текущая максимальная — `059`. Новые — **060+**, с парным `*_readback.sql` (и `*_rollback.sql` где уместно), как принято в проекте.

---

## 3. Модуль A — «Залишки» (ежедневный отчёт остатков)

### 3.1 Бизнес-правила
- Показываем **готовую продукцию/товары из меню** (Poster `menu.getProducts`: `type=2` товар, `type=3` техкарта) — не сырьё. Разбивка — по меню-категориям (`menu.getCategories`). Все категории.
- Единицы — как в Poster (`шт`/`кг`/…), отображение через `shared/lib/productUnits.ts` (`formatProductUnitUk`).
- Отчёт — на каждый магазин отдельно. Продавчиня видит список своих магазинов и для каждого скачивает PDF.
- Снапшот фиксируется один раз в день в 15:00 (Киев) и доступен для скачивания; дополнительно — кнопка «Оновити зараз» (live-пересчёт по требованию, см. §3.4).
- «За сегодня» = снапшот текущего киевского дня. История снапшотов хранится (для повторного скачивания и аудита).

### 3.2 Источник данных и маппинг (Poster)
Для одного магазина (`spot_id` → `storage_id`):

1. `menu.getProducts` (один раз на весь прогон, кэшируем) → справочник: `product_id`, `product_name`, `menu_category_id`, `type`, `ingredient_id`, `unit`.
2. `menu.getCategories` (один раз) → имена категорий, порядок сортировки.
3. `access.getSpots` (один раз) → карта `spot_id → storage_id` (с валидацией «ровно один склад»; иначе статус «маппинг не подтверждён», как в `posterStock.ts`).
4. `storage.getStorageLeftovers(storage_id, zero_leftovers=true)` — по одному запросу на склад (26 складов, ограниченная конкурентность 5).
5. **Сшивка остатков с продуктами:** для каждого продукта меню берём его `ingredient_id` (для техкарт) либо сопоставляем товар напрямую; ищем в остатках строку с тем же `ingredient_id`; `leftover` → количество, `ingredient_unit` → единица. Продукты без `ingredient_id` помечаем `product_without_stock_id` (в PDF не выводим количество, либо прячем — см. §3.6).

> **Важно (ловушка Poster):** `storage.getStorageLeftovers` возвращает остатки по `ingredient_id`. У техкарт (хлеб и т.п.) остаток числится на виртуальном ингредиенте с тем же именем. Поэтому связка идёт через `menu.getProducts.ingredient_id`, а не через `product_id`. Этот нюанс уже отработан в `posterStock.ts` и задокументирован в KB (`poster_knowledge_base/.../storage.getStorageLeftovers.md`).

### 3.3 Используемые методы Poster (Модуль A)
| Метод | Назначение | Частота за прогон |
|---|---|---|
| `access.getSpots` | карта spot → storage | 1 |
| `menu.getCategories` | категории + сортировка | 1 |
| `menu.getProducts` | справочник товаров/техкарт (`type`, `ingredient_id`, `unit`) | 1 (пагинация до 500) |
| `storage.getStorageLeftovers` | остатки по складу | по 1 на активный склад (≈26) |

Итого за дневной прогон ≈ **29 вызовов** Poster. Токен — `POSTER_TOKEN` (server-only env, уже используется в админ-скриптах).

### 3.4 Архитектура модуля A

```
15:00 Kyiv ─▶ Vercel Cron ─▶ /api/cron/stock-snapshot
                                   │
                                   ├─ Poster: getSpots, getCategories, getProducts, getStorageLeftovers×N
                                   ├─ сшивка product↔ingredient↔leftover, группировка по категориям
                                   └─ upsert в feedbackgb.stock_snapshots (+ stock_snapshot_lines)
                                                     │
Продавчиня (Mini App) ─▶ раздел «Залишки»
   GET /api/stock/stores          (её магазины)
   GET /api/stock/snapshot?store  (готовый снапшот за сегодня, JSON для превью)
   GET /api/stock/report.pdf?store&date  (рендер PDF из снапшота → download)
   POST /api/stock/refresh?store  (опц.: live-пересчёт одного магазина по требованию)
```

- **Крон:** добавить в `feedback-app/vercel.json` cron на 15:00 Киев. По образцу `daily-report`: ставим два UTC-времени (12:00 и 13:00 UTC) и внутри гейтим по `getKyivClock().hour === 15`, чтобы покрыть EET/EEST без двойного запуска.
- **Снапшот** считается на бэке и кладётся в БД (а не держится в памяти), чтобы PDF можно было отдать мгновенно и повторно, и чтобы был аудит.
- **PDF** генерится по запросу из снапшота (не на кроне), чтобы не хранить бинарники и чтобы язык/форматирование можно было менять.

### 3.5 Генерация PDF (технический выбор)
Среда — Vercel Node.js (Fluid Compute), Next.js 14. Рекомендуемый вариант:

- **`@react-pdf/renderer`** (server-side, чистый JS, без headless-браузера). Плюсы: нет тяжёлого Chromium, быстрый cold start, детерминированный layout, легко таблицы/категории, кириллица через встроенный TTF-шрифт (регистрируем Inter/Roboto с поддержкой кириллицы). Отдаём как `application/pdf` стримом из route handler.
- Альтернатива — `pdfmake` (похожие плюсы). **Не рекомендуется** puppeteer/`@sparticuz/chromium` — тяжело, дольше, больше размер функции.

Шрифт с кириллицей кладём в `feedback-app/src/assets/fonts/` и регистрируем в рендерере. Макет PDF — см. §3.6 и SVG-макеты.

### 3.6 Содержимое PDF
- **Шапка:** логотип/название, «Залишки — <Магазин>», дата и время снапшота (Киев), ФИО продавчини (кто скачал), пометка «джерело: Poster, зріз на HH:MM».
- **Тело:** секции по категориям (в порядке `menu.getCategories`). В каждой — таблица: `Товар | Кількість | Од.`. Количество — число с разумным округлением (шт — целые; кг — 3 знака). Внутри категории сортировка по имени.
- **Итоги по категории** (кол-во позиций в наличии) и общий счётчик.
- **Нулевые остатки:** по умолчанию показываем все категории; строки с остатком 0 — решение бизнес-правила: в v1 **показываем** (видно, что реально кончилось). Легко переключить флагом (на интервью выбран охват «все категории»; про нули отдельно не уточнялось — ставим переключатель в query, дефолт «показывать всё»).
- **Проблемные статусы** (`stock_row_missing`, `poster_unavailable`, `storage_mapping_missing_or_ambiguous`) — отдельным блоком «Не вдалося підтвердити», чтобы PDF был честным.

### 3.7 Схема БД (новые таблицы, миграция `060_stock_snapshots.sql`)

> ⚠ **Неактуально (2026-11-30):** «Залишки» переведены на **on-demand** — таблица `stock_snapshots` и миграция `060` **удалены** вместе с кроном 15:00. Остатки читаются из Poster по запросу (PDF в любой момент). Раздел оставлен для истории; подробности — `STOCK_TAB_IMPLEMENTATION_2026-11-30.md`.
```
feedbackgb.stock_snapshots
  id uuid pk
  store_id int  -> categories.spots(spot_id)
  storage_id int
  snapshot_date date            -- киевский день
  taken_at timestamptz          -- реальное время среза
  source text ('cron_15','on_demand')
  poster_status text            -- ok / partial / poster_unavailable
  created_at timestamptz
  unique(store_id, snapshot_date)   -- один дневной снапшот на магазин (on_demand обновляет)

feedbackgb.stock_snapshot_lines
  id uuid pk
  snapshot_id uuid -> stock_snapshots(id) on delete cascade
  product_id int
  product_name text
  category_id text
  category_name text
  category_sort int
  unit text
  quantity numeric              -- остаток
  line_status text              -- available / stock_row_missing / no_stock_id
  index(snapshot_id, category_sort, product_name)
```
RLS + гранты только `service_role` (как в utility). Чтение продавчиней идёт через серверные роуты под сессией, не напрямую.

### 3.8 Новые маршруты (Модуль A)
| Метод/путь | Назначение | Доступ |
|---|---|---|
| `GET /api/cron/stock-snapshot` | дневной прогон снапшота по всем активным магазинам | cron-секрет (`checkCronAuth`) |
| `GET /api/stock/stores` | магазины продавчини (как `photo-report-stores`) | seller-сессия |
| `GET /api/stock/snapshot?store_id&date` | снапшот (JSON) для превью на экране | сессия + проверка прав на магазин |
| `GET /api/stock/report.pdf?store_id&date` | PDF-файл остатков | сессия + проверка прав на магазин |
| `POST /api/stock/refresh` `{store_id}` | live-пересчёт одного магазина (rate-limited) | сессия + проверка прав |

Контроль доступа — та же проверка, что в `photo-report-stores`/`canUseUtilityStore`: `store_id` ∈ {домашний} ∪ {активные `seller_store_permissions`}; для админов — все.

### 3.9 Клиентский UX (раздел «Залишки»)
- Пункт на главной Mini App → экран со списком «Мої магазини».
- По тапу на магазин — превью снапшота (время среза, категории-аккордеоны, кол-во/ед.) + кнопка **«Завантажити PDF»** и **«Оновити зараз»**.
- Состояния: загрузка, «ще не сформовано на сьогодні», «Poster недоступний — дані частково», офлайн.

---

## 4. Модуль B — «Постачання» (фото накладной → акт → Poster)

### 4.1 Бизнес-флоу
```
Продавчиня (Mini App)
  1. Обирає магазин (свій)
  2. Фотографує накладну (1..N фото)  ──▶ приватний bucket supply-invoice-photos
  3. Вручну додає позиції: товар/інгредієнт (пошук у каталозі) + кількість + сума
  4. Обирає постачальника (зі списку, синхр. з Poster) + дату
  5. Надсилає «Акт постачання» на перевірку        (status=submitted)
        │
Адмін/технолог (Admin panel)
  6. Бачить чергу актів, відкриває, звіряє фото vs позиції
  7a. «Повернути на виправлення» (needs_correction + нотатка)  ──▶ продавчиня править, ревізія+1
  7b. «Підтвердити» (verified)                                  ──▶ ставиться job у чергу Poster
        │
Worker (/api/cron/supply-poster або on-approve)
  8. storage.createSupply(supplier_id, storage_id, date, ingredient[])
  9. Зберігаємо poster_supply_id, status=posted (ідемпотентно; захист від подвійного запису)
```

Акт **не пишется в Poster до аппрува** (решение интервью). После аппрува — через job-очередь (как `utility_delivery_jobs`), что даёт ретраи и защиту от дублей.

### 4.2 Используемые методы Poster (Модуль B)
| Метод | Назначение |
|---|---|
| `storage.getSuppliers` | список поставщиков (для выбора + периодическая синхронизация в справочник) |
| `storage.createSupply` | создать поставку: `supply[date]`, `supply[supplier_id]`, `supply[storage_id]`, `supply[ingredient][]` c `{id, type, num, sum}` (`type`: 1 ингредиент, 2 товар, 3 п/ф). Возвращает `response` = id поставки |
| `storage.getSupply` | (опц.) readback после создания для подтверждения |
| `menu.getProducts` / `feedbackgb.v_products` | каталог для выбора позиций продавчиней |

> `createSupply` требует **id позиции и её `type`**. Поэтому ручной ввод в v1 — это не свободный текст, а выбор позиции из каталога (товар/ингредиент) + число + сумма. Фото накладной остаётся как доказательство/аудит и опора для админ-ревью.

### 4.3 Схема БД (миграция `supplies`, калька с utility)

> ⚠ **Номер миграции:** `061` уже занят реализованным списанием (`061_bread_writeoffs.sql`), а `060` удалён. Миграции «Постачання» присвоить **свободный следующий номер** при реализации (например `062_supplies.sql`). Ниже — содержимое, не номер.
```
feedbackgb.suppliers_cache        -- зеркало storage.getSuppliers (sync периодически)
  supplier_id int pk, name text, synced_at timestamptz, is_active bool

feedbackgb.supplies               -- шапка акта
  id uuid pk
  store_id int -> categories.spots(spot_id)
  storage_id int
  supplier_id int
  supply_date date
  submitted_by uuid -> users(id)
  source text ('home_store','replacement_permission','admin')
  client_submission_id uuid unique      -- идемпотентность отправки
  revision int, supersedes_id uuid, superseded_at timestamptz
  review_status text ('submitted','needs_correction','verified')
  reviewed_by uuid, reviewed_at timestamptz, review_note text
  poster_status text ('none','queued','posted','failed')
  poster_supply_id bigint                -- id поставки в Poster (после createSupply)
  comment text, submitted_at timestamptz
  unique(store_id, supply_date, client_submission_id)

feedbackgb.supply_lines
  id uuid pk, supply_id uuid -> supplies(id) on delete cascade
  item_id int                 -- product_id/ingredient_id в Poster
  item_type smallint          -- 1 ингредиент / 2 товар / 3 п/ф
  item_name text, unit text
  num numeric check (num > 0)
  sum numeric check (sum >= 0)

feedbackgb.supply_uploads       -- фото накладной (как utility_uploads)
  id, user_id, store_id, supply ref (claimed_by), storage_path, mime, bytes, sha256, expires_at
feedbackgb.supply_photos        -- связь submission↔upload + sort_order
feedbackgb.supply_poster_jobs   -- очередь записи в Poster (как utility_delivery_jobs)
  id, supply_id unique, state ('pending','sending','posted','retryable_failed','permanent_failed','uncertain')
  attempts, next_attempt_at, locked_until, poster_supply_id, last_error_code, posted_at
feedbackgb.supply_events        -- аудит (submitted/needs_correction/verified/posted/failed)
```
RPC по образцу utility: `submit_supply(...)` (идемпотентность, ревизии, проверка прав на магазин, клейм загрузок), `review_supply(...)` (только admin/super_admin; verified → вставка job в `supply_poster_jobs`), `claim_supply_poster_job(...)`. RLS + гранты только `service_role`. Bucket `supply-invoice-photos` (private, лимит ~2–4 МБ, jpeg/png/webp).

### 4.4 Новые маршруты (Модуль B)
**Апка продавчини (`feedback-app`):**
| Метод/путь | Назначение |
|---|---|
| `GET /api/supply/stores` | магазины продавчини |
| `GET /api/supply/suppliers` | список поставщиков (из `suppliers_cache`) |
| `GET /api/supply/catalog?q&type` | поиск позиций (товары/ингредиенты) для строк акта |
| `POST /api/supply/uploads` | загрузка фото накладной (как utility uploads) |
| `POST /api/supply` | создать/переотправить акт (RPC `submit_supply`) |
| `GET /api/supply/mine` | мои акты + статусы (submitted/needs_correction/verified/posted) |
| `GET /api/supply/[id]` | детали акта |

**Админка (`feedback-admin`):**
| Метод/путь | Назначение |
|---|---|
| `GET /api/admin/supply/queue` | очередь актов на ревью |
| `GET /api/admin/supply/[id]` | акт + фото + позиции |
| `POST /api/admin/supply/[id]/review` | verified / needs_correction (RPC `review_supply`) |
| `GET /api/cron/supply-poster` **или** on-approve enqueue | воркер: клеймит job → `storage.createSupply` → сохраняет `poster_supply_id` |

### 4.5 Идемпотентность и защита склада
- Отправка акта — по `client_submission_id` (как utility): повтор не создаёт дубль.
- Запись в Poster — через `supply_poster_jobs` с состояниями и `attempts`; перед `createSupply` проверяем, что `poster_supply_id` ещё не проставлен; после — сохраняем id и `state=posted`. Состояние `uncertain` (ответ Poster не дошёл) — ручная проверка через `storage.getSupplies` перед ретраем, чтобы не задвоить поставку.
- Правка после `verified` сервером запрещена продавчине (как `utility_verified_revision_requires_admin`).

### 4.6 Клиентский UX (раздел «Постачання»)
- Пункт на главной → «Нова накладна»: выбор магазина → камера/галерея (фото накладной, сжатие на клиенте через готовый `photoCompression.ts`) → добавление позиций (поиск по каталогу, кол-во, сумма) → выбор поставщика и даты → «Надіслати на перевірку».
- «Мої акти»: список со статусами и нотатками ревью; возврат на правку → редактирование и переотправка (ревизия+1).

---

## 5. Граф системы

### 5.1 Общая архитектура
```mermaid
flowchart LR
  subgraph Seller["📱 Mini App (feedback-app)"]
    UIa["Розділ «Залишки»"]
    UIb["Розділ «Постачання»"]
  end
  subgraph API["Next.js API (feedback-app)"]
    CRONa["/api/cron/stock-snapshot (15:00)"]
    Sa["/api/stock/* (+report.pdf)"]
    Sb["/api/supply/*"]
  end
  subgraph Admin["🖥 Admin (feedback-admin)"]
    Q["Черга актів постачання"]
    Rv["/api/admin/supply/[id]/review"]
    W["Worker: supply-poster job"]
  end
  subgraph DB["🗄 Supabase (feedbackgb)"]
    SS["stock_snapshots / _lines"]
    SUP["supplies / lines / uploads / photos / poster_jobs / events"]
    USR["users + seller_store_permissions"]
    VP["v_products / v_stores"]
  end
  POSTER["☁ Poster API\naccess.getSpots · menu.getProducts/Categories\nstorage.getStorageLeftovers · getSuppliers · createSupply"]

  CRONa --> POSTER
  CRONa --> SS
  UIa --> Sa --> SS
  Sa -->|PDF @react-pdf| UIa
  UIb --> Sb --> SUP
  Sb --> VP
  Q --> SUP
  Rv --> SUP
  W --> SUP
  W --> POSTER
  Sa --> USR
  Sb --> USR
```

### 5.2 Sequence — ежедневный отчёт остатков
```mermaid
sequenceDiagram
  autonumber
  participant Cron as Vercel Cron 15:00
  participant API as /api/cron/stock-snapshot
  participant P as Poster
  participant DB as stock_snapshots
  participant S as Продавчиня
  participant PDF as /api/stock/report.pdf
  Cron->>API: GET (cron secret)
  API->>API: гейт getKyivClock().hour==15
  API->>P: access.getSpots / menu.getCategories / menu.getProducts
  loop кожен активний склад
    API->>P: storage.getStorageLeftovers(storage_id)
  end
  API->>API: сшивка product↔ingredient↔leftover, групування по категоріях
  API->>DB: upsert снапшот + lines
  S->>PDF: GET report.pdf?store_id (сесія)
  PDF->>DB: читає снапшот (перевірка прав на магазин)
  PDF-->>S: application/pdf (скачування)
```

### 5.3 Sequence — поставка с ревью
```mermaid
sequenceDiagram
  autonumber
  participant S as Продавчиня
  participant A as feedback-app /api/supply
  participant DB as supplies
  participant Adm as Адмін (feedback-admin)
  participant W as Worker supply-poster
  participant P as Poster
  S->>A: POST uploads (фото накладної)
  S->>A: POST /api/supply (позиції+постачальник+дата, client_submission_id)
  A->>DB: submit_supply() -> submitted
  Adm->>DB: review_supply(verified)
  DB->>DB: enqueue supply_poster_jobs(pending)
  W->>DB: claim_supply_poster_job()
  W->>P: storage.createSupply(...)
  P-->>W: response = supply_id
  W->>DB: poster_supply_id, state=posted
  Note over W,P: збій/uncertain -> getSupplies перед ретраєм (анти-дубль)
```

---

## 6. Макеты

Файл макетов (мобильные экраны Mini App + экран ревью в админке): [`docs/seller-stock-and-supply-mockups.svg`](./seller-stock-and-supply-mockups.svg). Экраны:
1. Главная Mini App — новые пункты «Залишки» и «Постачання».
2. «Залишки» → список магазинов.
3. «Залишки» → превью снапшота по категориям + «Завантажити PDF».
4. Пример страницы PDF (шапка + категории + таблица шт/кг).
5. «Постачання» → фото накладной + ручной ввод позиций.
6. «Постачання» → мои акты со статусами.
7. Админка → очередь актов и экран ревью (фото vs позиции, «Підтвердити»/«Виправити»).

---

## 7. Пошаговый план внедрения

**Фаза 0 — фундамент (shared)**
1. Вынести клиент Poster в общий модуль (из `feedback-admin/.../posterApi.ts` + `posterStock.ts`) — переиспользовать в `feedback-app`. Учитывать правило single-source `shared/lib` (память проекта: drift-check hook).
2. Добавить `POSTER_TOKEN`, `NEXT_PUBLIC_POSTER_CDN_BASE_URL` в env `feedback-app` (server-only для токена).
3. Выбрать и подключить PDF-рендерер (`@react-pdf/renderer`) + кириллический шрифт.

**Фаза A — «Залишки»**
4. Миграция `060_stock_snapshots.sql` (+ readback).
5. `GET /api/cron/stock-snapshot` + запись снапшота; cron в `feedback-app/vercel.json` (12:00 и 13:00 UTC, гейт на киевский час 15).
6. `GET /api/stock/stores|snapshot`, `GET /api/stock/report.pdf`, `POST /api/stock/refresh` + контроль прав.
7. UI-раздел «Залишки» (список магазинов → превью → PDF/обновить).
8. Тесты (Vitest): сшивка product↔ingredient, группировка по категориям, права на магазин, PDF-роут (smoke).

**Фаза B — «Постачання»**
9. Миграция поставок (`062_supplies.sql` или следующий свободный номер; `061` занят списанием) + readback: таблицы, RPC, RLS, bucket.
10. Синхронизация `suppliers_cache` (из `storage.getSuppliers`).
11. Апка: `uploads`, `POST /api/supply`, `catalog`, `suppliers`, `mine`, `[id]` + UI (фото + позиции + отправка).
12. Админка: очередь, экран ревью, `review` (verified/needs_correction).
13. Worker записи в Poster: `supply_poster_jobs` + `storage.createSupply` + readback/анти-дубль.
14. Тесты: идемпотентность отправки, ревизии, запрет правки после verified, анти-дубль записи в Poster, права.

**Фаза C — приёмка**
15. Прогон на staging (как требует политика миграций: сначала staging), сверка маппинга склад↔магазин (`verify-poster-store-storage-map.mjs`), тест с реальным Poster-токеном на ограниченном числе точек.
16. Документация модулей в `docs/` + обновление `PROJECT_GUIDE.md`/`MODULES_AND_ROUTES.md`.

---

## 8. Риски и открытые вопросы

**Допущения (принял сам; при расхождении — поправим):**
- Остатки в PDF — снимок на 15:00; нулевые строки показываем (переключатель оставлен). Округление: шт — целые, весовые — 3 знака.
- «Ручной ввод» позиций поставки = выбор позиции из каталога Poster (иначе `createSupply` не примет: нужен `id`+`type`). Фото — доказательство/аудит.
- Склад-получатель поставки = склад магазина продавчини (`spot→storage`).
- Ревью поставок делают те же роли, что и ревью utility (`admin`/`super_admin`).

**Риски:**
- **PDF-рендер на serverless** — проверить cold start и размер функции; при проблемах fallback на `pdfmake`.
- **Производительность снапшота** — 26 складов × getStorageLeftovers; оставить конкурентность 5, таймауты, статус `partial` при недоступности Poster.
- **Анти-дубль в Poster** — критично для `createSupply`; обязательна readback-сверка на `uncertain`.
- **Актуальность маппинга склад↔магазин** — снимок от 29.09.2026; перед продом перепроверить скриптом.
- **Политика миграций** — только после staging-приёмки катить на прод (прямо прописано в 030).

**Вопросы к бизнесу (не блокируют старт реализации):**
- Показывать ли нулевые остатки в PDF (дефолт — да)?
- Нужна ли всё же Telegram-нотификация «звіт готовий о 15:00» при модели «скачивание в апке»?
- Для поставки: одна накладная = один поставщик = один склад (да/нет)? Нужны ли цены/суммы обязательно или допускается без суммы?

---

## 9. Сводная карта API

### 9.1 Методы Poster
| Модуль | Метод | Назначение |
|---|---|---|
| A | `access.getSpots` | spot→storage |
| A | `menu.getCategories` | категории |
| A | `menu.getProducts` | товары/техкарты (`type`,`ingredient_id`,`unit`) |
| A | `storage.getStorageLeftovers` | остатки по складу |
| B | `storage.getSuppliers` | поставщики |
| B | `storage.createSupply` | создать поставку |
| B | `storage.getSupply` / `getSupplies` | readback / анти-дубль |

### 9.2 Новые внутренние маршруты
| Приложение | Маршрут |
|---|---|
| feedback-app | `GET /api/cron/stock-snapshot` |
| feedback-app | `GET /api/stock/stores` · `GET /api/stock/snapshot` · `GET /api/stock/report.pdf` · `POST /api/stock/refresh` |
| feedback-app | `GET /api/supply/stores|suppliers|catalog|mine` · `GET /api/supply/[id]` · `POST /api/supply` · `POST /api/supply/uploads` |
| feedback-admin | `GET /api/admin/supply/queue` · `GET /api/admin/supply/[id]` · `POST /api/admin/supply/[id]/review` · worker `supply-poster` |

### 9.3 Новые объекты БД
`feedbackgb.stock_snapshots`, `feedbackgb.stock_snapshot_lines`, `feedbackgb.suppliers_cache`, `feedbackgb.supplies`, `feedbackgb.supply_lines`, `feedbackgb.supply_uploads`, `feedbackgb.supply_photos`, `feedbackgb.supply_poster_jobs`, `feedbackgb.supply_events` + RPC `submit_supply`, `review_supply`, `claim_supply_poster_job`. Buckets: `supply-invoice-photos`.

---

*Документ описывает дизайн и план. Код по модулям A/B пишется в последующих коммитах этой ветки после подтверждения допущений §8.*
