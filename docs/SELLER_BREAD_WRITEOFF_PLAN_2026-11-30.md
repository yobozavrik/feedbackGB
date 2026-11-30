# План: Модуль C — «Списання хлібу» (переміщення на склад списання)

**Дата:** 2026-11-30
**Ветка:** `feature/seller-stock-and-supply`
**Апка:** `feedback-app` (Telegram Mini App) + `feedback-admin` (опц. ревʼю)
**Связанный документ:** [`SELLER_STOCK_AND_SUPPLY_PLAN_2026-11-30.md`](./SELLER_STOCK_AND_SUPPLY_PLAN_2026-11-30.md) (Модули A «Залишки» и B «Постачання»)
**Статус:** design / план к реализации

> **Размещение:** «Списання хлібу» — пункт внутри хаба **«Продукція магазину»** (маршрут `/store-products/writeoff`), рядом с «Повідомити про товар», «Залишки», «Постачання». Главная не меняется (см. §0 основного плана).
> **Сухой запуск (v1):** сначала экран и поток на заглушках, **без реального `storage.createMoving`**; реальная запись переміщення в Poster — после утверждения.
>
> **РЕАЛИЗОВАНО (2026-11-30):** модуль собран и подключён к Poster. Склад назначения подтверждён — **«Списання ХЛІБА» = storage_id 54**. Поток: продавец выбирает позиции кат. 36/38 → количество (шт) → подтверждает → `storage.createMoving` (store storage → 54) **напрямую** (без админ-ревью в v1), идемпотентно по `client_submission_id`. Файлы: `lib/writeoff.ts`, `/api/writeoff/catalog`, `/api/writeoff`, `components/WriteoffForm.tsx`, миграция `061_bread_writeoffs.sql`.
>
> **⚠ КОРРЕКЦИЯ МЕХАНИЗМА (проверено на реальных перемещениях `storage.getMove`):** строки перемещения на склад 54 используют **`type: 2` (товар) и `id = product_id`**, `num` в шт — НЕ `type:1`/`ingredient_id` (как ошибочно было в §3.2 ниже). Продукты категорий 36/38 — все menu type 2 (товар). Проверено: в Poster уже 2009 перемещений на склад 54 (бизнес и сейчас так списывает хлеб), spot→storage у всех 25 точек однозначен (Клуб 18→52). Код исправлен на `type:2`/`product_id`. **Нужно:** применить миграцию 061 + боевой тест одного списания на staging. Админ-ревью — опция на потом.

---

## 1. Цель и бизнес-смысл

Продавчиня в конце дня списывает непроданный скоропортящийся хлеб и пиріжки. В апке она:
1. Выбирает магазин (свой).
2. Выбирает позиции **только из категорий «Крафтовий хліб» (id 36) и «Пиріжечки» (id 38)**.
3. Проставляет количество (шт) по каждой позиции.
4. Подтверждает акт.

На основании акта в Poster создаётся **переміщення (`storage.createMoving`)** со **склада магазина** на выделенный склад **«Списання хліб»**. Таким образом списанный хлеб:
- физически уходит с остатков магазина (корректные залишки для Модуля A),
- аккумулируется на отдельном складе «Списання хліб» — его легко посчитать и проанализировать (объём списаний по точкам/позициям/датам).

> **Важно о выборе механизма.** Пользователь сознательно моделирует списание как **переміщення на склад «Списання хліб»**, а НЕ как нативное Poster-списание (`storage.createWriteOff` / `getWastes` с reason_id). Это даёт:
> - единый аудируемый документ переміщення с источником и назначением;
> - изоляцию «браку» на отдельном складе (а не растворение в причинах списания);
> - возможность сверки «сколько реально списано по хлебу» одним запросом `getMoves(to_storage = Списання хліб)`.
> План реализует именно `createMoving`. Нативный `createWriteOff` оставлен как альтернатива в §9.

---

## 2. Что переиспользуем из уже спроектированного

Модуль C — «младший брат» Модулей A/B и почти целиком строится на готовых кирпичах:

| Нужно | Откуда берём |
|---|---|
| Клиент Poster (`posterRequest`) | общий модуль из `posterApi.ts` (Фаза 0 основного плана) |
| Карта `spot_id → storage_id` (склад магазина = источник) | `access.getSpots` + справочник (как в Модуле A, `POSTER_STORE_STORAGE_REFERENCE`) |
| Связка `product → ingredient_id` | `menu.getProducts` (как в Модуле A — остаток/движение техкарт идёт по `ingredient_id`) |
| Каталог позиций для выбора | `v_products` / `menu.getProducts`, фильтр по `menu_category_id ∈ {36, 38}` |
| Права продавчини на магазин | `users.store_id` + `seller_store_permissions` (как везде) |
| Воркфлоу «отправка → (ревʼю) → запись в Poster через job-очередь» | калька `utility-readings` / Модуля B: идемпотентность, ревизии, `*_jobs`, анти-дубль |
| Единицы шт/кг | `shared/lib/productUnits.ts` |

Отличия от Модуля B: **нет фото**, **нет поставщика и сумм**, фиксированный фильтр категорий, назначение — константный склад «Списання хліб».

---

## 3. Механизм в Poster (детально)

### 3.1 Метод записи
`POST storage.createMoving`
| Параметр | Значение в нашем кейсе |
|---|---|
| `moving[date]` | дата/время подтверждения (`YYYY-MM-DD HH:MM:SS`, Киев) |
| `moving[from_storage_id]` | **склад магазина** продавчини (`spot → storage`) |
| `moving[to_storage_id]` | **склад «Списання хліб»** (резолв по имени, см. §3.3) |
| `moving[comment]` | `Списання хлібу · <Магазин> · <продавчиня> · акт <id>` |
| `ingredient[]` | по строке на позицию: `{ id, type, num }` |
Ответ: `{ "response": <moving_id> }`.

### 3.2 Маппинг строки акта → объект `ingredient`
Хлеб/пиріжки — техкарты (type 3), но **физический остаток лежит на виртуальном ингредиенте** с `ingredient_id`. Движение склада идёт по ингредиенту:
- `id` = `menu.getProducts[product].ingredient_id` выбранного продукта;
- `type` = `1` (ингредиент);
- `num` = количество, введённое продавчиней (в единице этого ингредиента — для хлеба обычно `шт`).

> Это та же «ловушка техкарт», что и в Модуле A и подтверждена скриптами анализа переміщень хлеба в KB (фильтр по `from_storage == 42` оперирует ингредиентами). Продукты без `ingredient_id` в список выбора не попадают (нечего двигать по складу).

### 3.3 Склад назначения «Списання хліб»
В KB зафиксирован склад пекарни `storage_id = 42` («Склад Крафтова пекарня») — это **источник завоза**, не назначение списания. Отдельный склад **«Списання хліб»** нужно:
1. найти через `storage.getStorages` по имени (регистронезависимо, `delete = 0`);
2. сохранить его `storage_id` в конфиг (env `BREAD_WRITEOFF_STORAGE_ID`) или в справочную таблицу (предпочтительно — таблица, с readback-проверкой имени перед записью, как делали для `spot→storage`);
3. если склада нет — это блокер: его должен создать владелец аккаунта в Poster (или подтвердить точное имя). **Пункт подтверждения, см. §8.**

### 3.4 Анти-дубль
Перед `createMoving` проверяем, что по акту ещё нет `poster_moving_id`. После — сохраняем id. При неопределённом ответе (`uncertain`) сверяемся `storage.getMoves(dateFrom=today, dateTo=today)` по `from_storage`+`to_storage`+времени/комментарию, чтобы не создать двойное переміщення.

### 3.5 Используемые методы Poster (Модуль C)
| Метод | Назначение |
|---|---|
| `access.getSpots` | склад магазина (источник) |
| `menu.getProducts` | позиции категорий 36/38 + их `ingredient_id`, `unit` |
| `menu.getCategories` | имена/валидация категорий 36, 38 |
| `storage.getStorages` | резолв склада «Списання хліб» (разово/периодически) |
| `storage.createMoving` | создать акт переміщення (списання) |
| `storage.getMoves` | анти-дубль / readback |

---

## 4. Архитектура и поток

```mermaid
sequenceDiagram
  autonumber
  participant S as Продавчиня (Mini App)
  participant A as feedback-app /api/writeoff
  participant DB as bread_writeoffs
  participant Adm as Адмін (опц.)
  participant W as Worker moving-poster
  participant P as Poster
  S->>A: GET /api/writeoff/catalog (кат. 36,38 для магазину)
  S->>A: POST /api/writeoff (позиції+кількості, client_submission_id)
  A->>DB: submit_bread_writeoff() -> submitted
  opt адмін-ревʼю (конфіг-прапор)
    Adm->>DB: review_bread_writeoff(verified|needs_correction)
  end
  DB->>DB: enqueue moving_jobs(pending)   %% одразу або після ревʼю
  W->>DB: claim_bread_writeoff_job()
  W->>P: storage.createMoving(from=склад магазину, to=Списання хліб, ingredient[])
  P-->>W: response = moving_id
  W->>DB: poster_moving_id, state=posted
  Note over W,P: uncertain -> getMoves перед ретраєм (анти-дубль)
```

Поток по умолчанию (по описанию задачи): продавчиня **подтверждает → акт сразу ставится в очередь и пишется в Poster**. Админ-ревʼю — опциональный шлюз (конфиг-флаг), по аналогии с Модулем B; рекомендую включить его хотя бы на старте (контроль объёмов списания). Решение — §8.

---

## 5. Схема БД (миграция `062_bread_writeoffs.sql`, калька utility/supply)

```
feedbackgb.bread_writeoffs                 -- шапка акта
  id uuid pk
  store_id int -> categories.spots(spot_id)
  from_storage_id int                      -- склад магазина (источник)
  to_storage_id int                        -- склад «Списання хліб» (назначение)
  writeoff_date date
  submitted_by uuid -> users(id)
  source text ('home_store','replacement_permission','admin')
  client_submission_id uuid unique         -- идемпотентность
  revision int, supersedes_id uuid, superseded_at timestamptz
  review_status text ('submitted','needs_correction','verified')  -- если ревью включено
  reviewed_by uuid, reviewed_at timestamptz, review_note text
  poster_status text ('none','queued','posted','failed')
  poster_moving_id bigint                   -- id переміщення в Poster
  comment text, submitted_at timestamptz

feedbackgb.bread_writeoff_lines
  id uuid pk, writeoff_id uuid -> bread_writeoffs(id) on delete cascade
  product_id int
  ingredient_id int                         -- то, что реально двигаем (type=1)
  item_name text
  category_id text check (category_id in ('36','38'))   -- жёсткая валидация охвата
  unit text
  num numeric check (num > 0)

feedbackgb.bread_writeoff_jobs             -- очередь записи в Poster (как utility_delivery_jobs)
  id, writeoff_id unique, state ('pending','sending','posted','retryable_failed','permanent_failed','uncertain')
  attempts, next_attempt_at, locked_until, poster_moving_id, last_error_code, posted_at

feedbackgb.bread_writeoff_events           -- аудит (submitted/verified/needs_correction/posted/failed)
```

RPC (по образцу utility):
- `submit_bread_writeoff(...)` — валидация прав на магазин, идемпотентность по `client_submission_id`, ревизии; **серверная проверка, что все строки принадлежат категориям 36/38 и имеют `ingredient_id`**; (если ревью выключено — сразу enqueue job).
- `review_bread_writeoff(...)` — только admin/super_admin; `verified` → enqueue `bread_writeoff_jobs`.
- `claim_bread_writeoff_job(...)` — клейм задачи воркером.

RLS + гранты только `service_role` (как во всех feedbackgb-таблицах воркфлоу). Фото-bucket **не нужен**.

---

## 6. Маршруты

**Апка (`feedback-app`):**
| Метод/путь | Назначение |
|---|---|
| `GET /api/writeoff/stores` | магазины продавчини |
| `GET /api/writeoff/catalog?store_id&q` | позиции категорий 36/38 (с `ingredient_id`, unit); опц. текущий остаток для подсказки |
| `POST /api/writeoff` | создать/переотправить акт (RPC `submit_bread_writeoff`) |
| `GET /api/writeoff/mine` | мои акты + статусы (submitted/verified/posted) |
| `GET /api/writeoff/[id]` | детали акта |

**Воркер записи в Poster:**
| Метод/путь | Назначение |
|---|---|
| `GET /api/cron/writeoff-poster` **или** on-confirm/on-approve enqueue | клеймит job → `storage.createMoving` → сохраняет `poster_moving_id` (анти-дубль через `getMoves`) |

**Админка (`feedback-admin`, если ревью включено):**
| Метод/путь | Назначение |
|---|---|
| `GET /api/admin/writeoff/queue` | очередь актов на ревʼю |
| `POST /api/admin/writeoff/[id]/review` | verified / needs_correction |

---

## 7. Клиентский UX (раздел «Списання хлібу»)

Пункт на главной Mini App → экран:

```
┌──────────────────────────────┐
│  🗑 Списання хлібу            │
│  Магазин: Клуб ▾             │
├──────────────────────────────┤
│  🍞 Крафтовий хліб            │
│   Батон нарізний   [  3 ] шт │
│   Хліб Француз     [  1 ] шт │
│   Чіабата          [  0 ] шт │
│  🥟 Пиріжечки                 │
│   Пиріжок з вишнею [  5 ] шт │
│   Пиріжок з м’ясом [  2 ] шт │
├──────────────────────────────┤
│  Разом позицій: 4 · 11 шт    │
│  [  Підтвердити списання  ]  │
│  Створиться переміщення:     │
│  Клуб → склад «Списання хліб»│
└──────────────────────────────┘
```

- Показываем только категории 36/38; по тапу «+/-» или ввод числа; позиции с `0` в акт не попадают.
- Подсказка «на залишку: N» (опц., из текущего снапшота Модуля A) — чтобы не списать больше, чем есть; серверная валидация количества по текущему остатку (мягкое предупреждение / жёсткий лимит — §8).
- После подтверждения — экран «Акт №… створено», статус (в очереди → проведено в Poster), в «Мої акти» видно историю.
- Состояния: офлайн (готовый `offlineDb.ts`), Poster недоступен (акт сохранён, запись отложена очередью).

---

## 8. Пошаговый план реализации

**Предусловие (из основного плана):** Фаза 0 — общий клиент Poster + `POSTER_TOKEN` в `feedback-app`. Если Модуль A/B ещё не начаты, Фаза 0 общая.

1. **Резолв склада назначения.** Запустить `storage.getStorages`, найти «Списання хліб», зафиксировать `storage_id` в справочной таблице/‎env + readback-проверка имени. (Блокер, если склада нет — создать в Poster / подтвердить имя.)
2. **Миграция `062_bread_writeoffs.sql`** (+ `_readback`): таблицы, RPC, RLS, жёсткая валидация категорий 36/38 и наличия `ingredient_id`.
3. **Каталог:** `GET /api/writeoff/catalog` — выборка `v_products`/`menu.getProducts` по `menu_category_id ∈ {36,38}` + `ingredient_id`, unit; опц. текущий остаток.
4. **Отправка акта:** `POST /api/writeoff` → `submit_bread_writeoff` (права, идемпотентность, ревизии, валидация строк).
5. **Очередь → Poster:** `bread_writeoff_jobs` + воркер `createMoving(from=склад магазина, to=Списання хліб, ingredient[type=1])` + сохранение `poster_moving_id` + анти-дубль через `getMoves`.
6. **UI-раздел «Списання хлібу»** (выбор магазина → список 36/38 → количества → подтверждение → статус). Переиспользовать офлайн/компрессию/пикер из существующих компонентов.
7. **(Опц.) Админ-ревʼю:** очередь + `review_bread_writeoff` (если включаем шлюз).
8. **«Мої акти»** + статусы (submitted/verified/posted/failed) и повтор при ошибке Poster.
9. **Тесты (Vitest):** фильтр категорий 36/38, маппинг product→ingredient_id, запрет позиций вне 36/38 на сервере, идемпотентность, ревизии, анти-дубль записи переміщення, права на магазин.
10. **Приёмка на staging:** сверка склада назначения и `spot→storage`, тест `createMoving` на 1 магазине с реальным токеном, проверка, что остаток магазина уменьшился и накопился на «Списання хліб».
11. **Документация** в `docs/` + обновление `MODULES_AND_ROUTES.md`.

---

## 9. Риски, альтернативы и вопросы

**Допущения (приняты; при расхождении — поправим):**
- Списание моделируется как `createMoving` магазин → «Списання хліб» (по постановке задачи), не как `createWriteOff`.
- Строки двигаются по `ingredient_id` с `type=1`, `num` в шт (единица ингредиента хлеба).
- Источник = склад магазина продавчини; назначение = единый склад «Списання хліб».
- По умолчанию: продавчиня подтверждает → запись в Poster (через очередь). Рекомендую опциональный админ-шлюз — финально см. вопрос ниже.

**Альтернатива (не выбрана):** нативное списание `storage.createWriteOff` (с `reason_id`, напр. reason «списання ХЛІБА» = 54 по данным KB) — короче (без второго склада), но теряется отдельный аудит объёма и обособление брака. Можно добавить позже как второй режим.

**Риски:**
- **Нет склада «Списання хліб»** в аккаунте / неточное имя → блокер записи. Резолвить и подтвердить до прода.
- **Единица ингредиента ≠ шт** для отдельных позиций (напр. весовой хлеб) → показывать и валидировать unit из `menu.getProducts`.
- **Двойное переміщення** при сбое сети → обязательна `getMoves`-сверка на `uncertain`.
- **Списание больше остатка** → как минимум предупреждение, лучше серверный лимит по снапшоту Модуля A.
- Политика миграций: сначала staging, затем прод (как в проекте).

**Вопросы к бизнесу (не блокируют написание кода, кроме п.1):**
1. Точное имя склада назначения («Списання хліб»?) и существует ли он в Poster. *(блокер записи)*
2. Нужен ли админ-ревʼю перед записью в Poster, или продавчиня пишет сразу?
3. Ограничивать ли списание текущим остатком (жёстко/мягко)?
4. Только категории 36 и 38, или список категорий стоит сделать настраиваемым?

---

## 10. Сводка новых объектов

- **Poster:** `storage.createMoving` (+ `getStorages`, `getMoves`, `getSpots`, `menu.getProducts/Categories`).
- **БД:** `feedbackgb.bread_writeoffs`, `bread_writeoff_lines`, `bread_writeoff_jobs`, `bread_writeoff_events` + RPC `submit_bread_writeoff`, `review_bread_writeoff`, `claim_bread_writeoff_job`. Конфиг: `BREAD_WRITEOFF_STORAGE_ID` (или справочная таблица).
- **Маршруты:** `/api/writeoff/{stores,catalog,mine,[id]}`, `POST /api/writeoff`, воркер `writeoff-poster`, (опц.) `/api/admin/writeoff/{queue,[id]/review}`.

---

*Документ описывает дизайн и план Модуля C. Реализация — в последующих коммитах ветки после подтверждения п.1 §9 (склад назначения).*
