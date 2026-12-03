# Модуль «Продукція магазину» — полная документация

**Дата:** 2026-11-30
**Ветка:** `feature/seller-stock-and-supply` · **PR:** yobozavrik/feedbackGB#41
**Апка:** `feedback-app` (Telegram Mini App) · **Админка:** `feedback-admin`
**Это главный документ.** Детальные документы перечислены в §12.

Раздел **«Продукція магазину»** на главной апки продавчинь превращён в хаб с тремя подразделами: **Залишки** (реализовано), **Списання хлібу** (план), **Постачання** (спецификация). Главная не меняется — карточка «Продукція магазину» открывает подменю.

> **Обновление (2026-11-30, позже):** остатки работают **только on-demand** — продавец открывает вкладку и скачивает PDF в любой момент (данные живые). **Крон 15:00 и персистентный снимок убраны** (`stock_snapshots`, `/api/cron/stock-snapshot`, миграция 060 удалены) — ежедневная рассылка не нужна, т.к. продавец получает остатки сам. Исторические снимки по дням при необходимости можно вернуть отдельно.

---

## 1. Статус-рапорт

| Подраздел | Что делает | Статус | Где |
|---|---|---|---|
| **Хаб «Продукція магазину»** | подменю: Повідомити + 3 раздела | ✅ реализовано | `products-menu/page.tsx` |
| **📦 Залишки** | остатки продуктов по своему магазину, по категориям, шт/кг + **PDF**; on-demand (без крона) | ✅ реализовано | `stock.*`, `/api/stock/*` |
| **🗑️ Списання хлібу** | выбор кат. 36/38, кол-во → `createMoving` магазин → «Списання ХЛІБА» (54) | ✅ реализовано (нужна миграция 061) | `writeoff.*`, `/api/writeoff/*`, `products-menu/writeoff` |
| **🧾 Постачання** | фото накладной + позиции из **ингредиентов** → ревью админа → `createSupply` | 🟡 спецификация + stub-экран | `SUPPLY_SELLER_FLOW_SPEC`, `products-menu/supply` |
| Самохост шрифтов | убрана зависимость сборки от Google Fonts | ✅ реализовано | `@fontsource-variable`, `layout.tsx` |

Легенда: ✅ работает в коде · 🟡 задокументировано, UI-заглушка, реальные методы Poster не подключены.

---

## 2. Карта навигации

```mermaid
flowchart TD
  H([Головна Mini App]) --> PM["🛍️ Продукція магазину — ХАБ<br/>/products-menu"]
  PM --> F["💬 Повідомити про товар<br/>мало/багато/брак (існуючий потік)"]
  PM --> ST["📦 Залишки ✅<br/>/products-menu/stock"]
  PM --> WO["🗑️ Списання хлібу 🟡<br/>/products-menu/writeoff"]
  PM --> SU["🧾 Постачання 🟡<br/>/products-menu/supply"]
  ST --> STp["вибір магазину → категорії → PDF"]
  H -.не змінюється.- H
```

---

## 3. Архитектура

```mermaid
flowchart LR
  subgraph App["📱 feedback-app"]
    UI["Хаб + вкладки"]
    SapiS["/api/stock/{stores,snapshot,report}"]
    SapiX["/api/supply/* · /api/writeoff/* (план)"]
    Cron["/api/cron/stock-snapshot (15:00)"]
    PDF["stockPdf (pdf-lib + DejaVu)"]
  end
  subgraph Admin["🖥 feedback-admin"]
    Rev["Ревʼю поставок/списань (план)"]
    Work["Worker → Poster (план)"]
  end
  subgraph DB["🗄 Supabase feedbackgb"]
    SS["stock_snapshots / _lines ✅"]
    SUP["supplies·lines·uploads·photos·jobs·events (план)"]
    WOF["bread_writeoffs·... (план)"]
    USR["users + seller_store_permissions ✅"]
    VS["v_stores / v_products / v_ingredients"]
  end
  POSTER["☁ Poster API"]

  UI --> SapiS --> POSTER
  SapiS --> PDF
  Cron --> POSTER
  Cron --> SS
  SapiS --> USR
  UI --> SapiX --> SUP
  Rev --> SUP
  Work --> POSTER
  SapiS -. кеш каталогу 10хв .- POSTER
```

---

## 4. Схема БД (ER)

```mermaid
erDiagram
  spots ||--o{ stock_snapshots : "store_id"
  stock_snapshots ||--o{ stock_snapshot_lines : "snapshot_id"
  users ||--o{ seller_store_permissions : "seller_id"
  spots ||--o{ seller_store_permissions : "store_id"
  spots ||--o{ supplies : "store_id (план)"
  supplies ||--o{ supply_lines : "(план)"
  supplies ||--o{ supply_photos : "(план)"
  supplies ||--o{ supply_poster_jobs : "(план)"
  spots ||--o{ bread_writeoffs : "store_id (план)"
  bread_writeoffs ||--o{ bread_writeoff_lines : "(план)"

  stock_snapshots {
    uuid id PK
    int store_id FK
    int storage_id
    date snapshot_date
    timestamptz taken_at
    text status
    int total_items
    int total_in_stock
  }
  stock_snapshot_lines {
    uuid id PK
    uuid snapshot_id FK
    int product_id
    text product_name
    text category_id
    text category_name
    text unit
    numeric quantity
  }
```

**Реализовано (миграция `061_bread_writeoffs.sql`):** одна таблица `bread_writeoffs` (идемпотентность + аудит списаний, `lines jsonb`, RLS `service_role`).
**«Залишки»:** БД не нужна — остатки on-demand из Poster (таблица `stock_snapshots`/миграция 060 **удалены** вместе с кроном 15:00).
**Запланировано («Постачання»):** `supplies`/`supply_lines`/`supply_uploads`/`supply_photos`/`supply_poster_jobs`/`supply_events`, `suppliers_cache`, `v_ingredients` — номер миграции будет назначен при реализации (061 уже занят списанием). Расширение списания (`bread_writeoff_lines/_jobs/_events` + RPC) — опция, см. `SELLER_BREAD_WRITEOFF_PLAN` §5.2.

---

## 5. Методы Poster

| Метод | Назначение | Где | Проверено live |
|---|---|---|---|
| `access.getSpots` | spot → storage | Залишки, Списання, Постачання | ✅ |
| `menu.getProducts` | каталог продуктов (+ingredient_id, type) | Залишки (362 поз.) | ✅ |
| `menu.getCategories` | категории | Залишки (31 кат.) | ✅ |
| `storage.getStorageLeftovers` | остатки по складу | Залишки | ✅ |
| `menu.getIngredients` | каталог **ингредиентов** | Постачання (план) | ✅ (поля) |
| `storage.getSuppliers` | поставщики | Постачання (план) | — |
| `storage.createSupply` | записать поставку (type 1) | Постачання (план) | — |
| `storage.createMoving` | переміщення (списання), строка `product_id`/`type:2` | Списання (реализовано) | ✅ (getMove/getMoves, склад 54) |
| `storage.getStorages` | резолв склада «Списання ХЛІБА» (54) | Списання | ✅ |
| `storage.getSupplies`/`getMoves`/`getMove` | анти-дубль/readback | Постачання (план)/Списання | ✅ (Списання) |

Токен — `POSTER_TOKEN` (server-only, только через `process.env`, в репозитории отсутствует). Запись в Poster: **«Списання» (createMoving) в v1 пишется напрямую**, по подтверждению продавчиней, без ревью (идемпотентно по `client_submission_id`). **«Постачання» (createSupply)** — план, с ревью админом. Админ-ревʼю для списания — опция на потом (см. `SELLER_BREAD_WRITEOFF_PLAN` §5.2).

---

## 6. Маршруты

**feedback-app (реализовано ✅):**
| Путь | Назначение |
|---|---|
| `GET /api/stock/stores` | магазины продавца (home + активные замены); админ — все |
| `GET /api/stock/snapshot?store_id` | живой срез остатков (проверка доступа) |
| `GET /api/stock/report?store_id` | PDF остатков (проверка доступа) |

**feedback-app (план 🟡):** `/api/supply/{stores,ingredients,suppliers,uploads,mine,[id]}`, `POST /api/supply`; `/api/writeoff/{stores,catalog,mine,[id]}`, `POST /api/writeoff`.
**feedback-admin (план 🟡):** `/api/admin/supply/{queue,[id]/review}`, `/api/admin/writeoff/{queue,[id]/review}`, worker’ы записи в Poster.

---

## 7. Контроль доступа

| Роль | stores | snapshot / report / (supply, writeoff) |
|---|---|---|
| **Продавець** | только свои (home + активные `seller_store_permissions`) | только свой `store_id`; чужой → **403** |
| **Админ / супер-админ** | все | любой `store_id` |
| Без сессии | — | **401** |

Роль берётся из подписанной сессии (`verifySession`); список магазинов продавца — `getSellerStores` (`users.store_id` ∪ активные `seller_store_permissions`). Клиент показывает только разрешённые магазины.

---

## 8. Залишки: как работает (реализовано)

1. `access.getSpots` → склад магазина (`storage_id`); не ровно один склад → `storage_unmapped`.
2. `menu.getProducts` (кэш 10 мин) → продукты (+`ingredient_id`, `menu_category_id`).
3. `menu.getCategories` → имена; **исключения**: «Верховода» (33) и скрытые (`category_hidden=1`).
4. `storage.getStorageLeftovers(storage_id)` → остатки по `ingredient_id`.
5. Сшивка `product.ingredient_id → leftover`; единица `ingredient_unit` → кг/г/л/мл/шт. Группировка по категориям, шт/кг. Сырьё-ингредиенты исключены по построению.
6. Вкладка (`StockView`): выбор магазина → категории → «Оновити», тумблер нулевых, кнопка **PDF**.
7. **Только on-demand** — продавец открывает вкладку и скачивает PDF в любой момент; данные живые. Планового среза/крона нет.

Детали: [`STOCK_TAB_IMPLEMENTATION`](./STOCK_TAB_IMPLEMENTATION_2026-11-30.md).

---

## 9. PDF и шрифты

- Генерация: `pdf-lib` + `@pdf-lib/fontkit`, `stockPdf.ts`. Дизайн: шапка-плашка, секции категорий с подложкой и счётчиком «в наличии/всего», зебра строк, приглушённые нули, футер с нумерацией.
- Шрифт **DejaVu Sans (subset Latin+Cyrillic)** встроен в бандл как base64 (`src/lib/fonts/dejavu.ts`) — без сети/ФС/трассировки, кириллица (ґ є і ї, №, ₴).
- Самохост интерфейсных шрифтов: `@fontsource-variable` (Inter/Onest/Manrope) — сборка больше не зависит от Google Fonts.

---

## 10. Трафик (сводка)

| | Размер |
|---|---:|
| PDF остатков (полный, 7 стр.) | ~29 КБ |
| Открыть вкладку (JSON) | ~25–40 КБ |
| Один просмотр + PDF (телефон) | ~60–90 КБ |
| Фото-отчёт (до 15×≤50 КБ) | ≤ 750 КБ |
| `menu.getProducts` (сервер↔Poster) | 2.9 МБ → кэш 10 мин |

Остатки+PDF ≈ 15–20% мобильного трафика продавца, остальное — фото-отчёты. Детали: [`TRAFFIC_ESTIMATE`](./TRAFFIC_ESTIMATE_2026-11-30.md).

---

## 11. Go-live чеклист

- [ ] env `feedback-app` (Vercel): `POSTER_TOKEN` (есть), `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`.
- [x] ~~Миграция 060 / крон 15:00~~ — убраны (остатки on-demand).
- [ ] Проверить маппинг склад↔магазин (`feedback-admin/scripts/verify-poster-store-storage-map.mjs`).
- [x] Склад «Списання ХЛІБА» подтверждён: **storage_id 54**. Для «Списання» применить миграцию `061_bread_writeoffs.sql` + боевой тест одного списания на staging.
- [ ] Для «Постачання»: подтвердить формат денег в `createSupply` на staging. *(блокер записи)*

---

## 12. Индекс документов

| Документ | Что внутри |
|---|---|
| [`PRODUCTS_MODULE_MASTER`](./PRODUCTS_MODULE_MASTER_2026-11-30.md) | **этот файл** — общая картина |
| [`SELLER_STOCK_AND_SUPPLY_PLAN`](./SELLER_STOCK_AND_SUPPLY_PLAN_2026-11-30.md) | планы Модулей A (Залишки) и B (Постачання), размещение, сухой запуск |
| [`STOCK_TAB_IMPLEMENTATION`](./STOCK_TAB_IMPLEMENTATION_2026-11-30.md) | реализация вкладки «Залишки» + PDF + сверка + доступ |
| [`SELLER_BREAD_WRITEOFF_PLAN`](./SELLER_BREAD_WRITEOFF_PLAN_2026-11-30.md) | Модуль C «Списання хлібу» (createMoving) |
| [`SUPPLY_SELLER_FLOW_SPEC`](./SUPPLY_SELLER_FLOW_SPEC_2026-11-30.md) | детальная спец «Постачання» (ингредиенты, оффлайн, очередь, ошибки, приёмка) |
| [`TRAFFIC_ESTIMATE`](./TRAFFIC_ESTIMATE_2026-11-30.md) | оценка трафика |
| [`seller-stock-and-supply-mockups.svg`](./seller-stock-and-supply-mockups.svg) | макеты 9 экранов |
| [`supply-seller-flow.svg`](./supply-seller-flow.svg) | схема маршрута «Постачання» |
| [`products-module-overview.svg`](./products-module-overview.svg) | обзорная схема модуля |

---

## 13. Журнал изменений (ветка)

| Коммит | Описание |
|---|---|
| `7749094` | исключения категорий, кэш каталога, редизайн PDF, оценка трафика |
| `7534a6e` | встроить шрифт PDF (base64), убрать fetch из public |
| `494031f` | PDF-выгрузка остатков + сверка Poster и доступа |
| `cb114cb` | рабочая вкладка «Залишки» + крон 15:00 |
| `b514665` | детальная спец «Постачання» (ингредиенты) |
| `7edb08c` | разделы внутри хаба «Продукція магазину» (сухой запуск) |
| `d9f77c9` | самохост шрифтов (@fontsource) |
| `448298f` | размещение внутри хаба + сухой запуск |
| `8cce780` | план «Списання хлібу» |
| `a973f9c` | планы и макеты Модулей A/B |

*Статусы ✅/🟡 отражают состояние на 2026-11-30. «Списання» (createMoving) реализовано, миграция — `061_bread_writeoffs.sql` (применить на staging + боевой тест, §11). «Постачання» (createSupply) — план; его миграция появится отдельным номером при реализации.*
