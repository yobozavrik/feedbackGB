# Спецификация: маршрут продавца «Постачання» (накладная → акт → Poster)

**Дата:** 2026-11-30
**Ветка:** `feature/seller-stock-and-supply`
**Апка:** `feedback-app` (Mini App) · раздел «Продукція магазину» → «Постачання» (`/products-menu/supply`)
**Админка:** `feedback-admin` (ревью актов)
**Связанные документы:** [`SELLER_STOCK_AND_SUPPLY_PLAN`](./SELLER_STOCK_AND_SUPPLY_PLAN_2026-11-30.md) (Модуль B), [`SELLER_BREAD_WRITEOFF_PLAN`](./SELLER_BREAD_WRITEOFF_PLAN_2026-11-30.md) (Модуль C)
**Статус:** детальный дизайн к реализации

> ## ⚠️ Ключевое уточнение (2026-11-30)
> Позиции поставки выбираются из **ингредиентов** (`menu.getIngredients`, `type = 1`), **НЕ** из готовых продуктов/техкарт. Накладная поставщика — это сырьё и расходники (мука, сахар, масло, упаковка-как-ингредиент), которые зачисляются на склад магазина. Поэтому каталог выбора в этом модуле — **справочник ингредиентов Poster**, а не меню товаров.

---

## 1. Обзор маршрута (что делает продавец)

1. Заходит: «Продукція магазину» → «Постачання» → «Нова накладна».
2. Выбирает **магазин** (свой: домашний или активная замена).
3. **Фотографирует накладную** (1..N фото; сжатие на клиенте).
4. **Добавляет позиции** — ищет **ингредиенты** в каталоге, по каждому вводит **количество** и **сумму**; единица измерения подтягивается из ингредиента.
5. Выбирает **поставщика** (поиск по справочнику) и **дату** поставки.
6. Отправляет **акт на проверку** (offline-safe, идемпотентно, через очередь).
7. Админ/технолог в админке сверяет фото и позиции → **подтверждает** или **возвращает на исправление**.
8. По подтверждению акт записывается в Poster как **поставка** (`storage.createSupply`) на склад магазина — идемпотентно, с анти-дублем.

Визуальная схема маршрута — [`docs/supply-seller-flow.svg`](./supply-seller-flow.svg) + граф в §6.

---

## 2. Источники данных и методы Poster

| Назначение | Метод Poster | Ключевые поля | Частота |
|---|---|---|---|
| Каталог **ингредиентов** (выбор позиций) | `menu.getIngredients` | `ingredient_id`, `ingredient_name`, `category_id`, `ingredient_unit` (`kg`/`p`/`l`/`g`/`ml`), `ingredient_barcode`, `ingredient_left` | синхр. (ночью) |
| Поиск **поставщика** | `storage.getSuppliers` | `supplier_id`, `supplier_name`, `supplier_adress`, `supplier_phone` | синхр. (ночью) |
| Склад магазина (куда зачислять) | `access.getSpots` | `spot_id` → `storages[].storage_id` | синхр. |
| **Запись поставки** | `storage.createSupply` | `supply[date]`, `supply[supplier_id]`, `supply[storage_id]`, `supply[ingredient][]` = `{id, type:1, num, sum}` → `response` = `supply_id` | on-approve |
| Анти-дубль / readback | `storage.getSupplies`, `storage.getSupplyIngredients` | `supply_id`, `supply_ingredient_num`, `supply_ingredient_sum` | при `uncertain` |

**Пример `menu.getIngredients` (ответ):**
```json
{ "response": [
  { "ingredient_id": "1", "ingredient_name": "Борошно в/г", "ingredient_unit": "kg", "category_id": "3", "ingredient_left": "120.500", "ingredient_barcode": "482000..." }
]}
```
**Пример `storage.getSuppliers` (ответ):**
```json
{ "response": [
  { "supplier_id": "14", "supplier_name": "ТОВ «Млин»", "supplier_adress": "Чернівці…", "supplier_phone": "+380…" }
]}
```
**Пример `storage.createSupply` (запрос, body):**
```
supply[date]        = 2026-11-30 16:40:00
supply[supplier_id] = 14
supply[storage_id]  = 52
ingredient[0][id]   = 1     ingredient[0][type] = 1   ingredient[0][num] = 25     ingredient[0][sum] = 1250.00
ingredient[1][id]   = 87    ingredient[1][type] = 1   ingredient[1][num] = 500    ingredient[1][sum] = 400.00
```
Ответ: `{ "response": 49 }` — `supply_id`.

> **Формат денег (⚠ проверить на live, критерий приёмки §11).** На чтении `getSupplyIngredients` суммы приходят в **копейках** (`supply_ingredient_sum: 10000` = 100.00 ₴). На запись `createSupply` `sum` — **общая сумма строки**; формат (гривни-decimal vs копейки) зафиксировать пробным вызовом в staging до продакшена. В спецификации примеры даны в гривнах-decimal; при подтверждении иного — конвертация на уровне worker.

---

## 3. Каталог ингредиентов и поиск

### 3.1 Синхронизация
Как и товары (`v_products`), ингредиенты синхронизируем в Supabase-вью **`feedbackgb.v_ingredients`** ночным джобом из `menu.getIngredients` (+ `menu.getCategoriesIngredients` для имён категорий). Поля: `id, name, category_id, category_name, unit, barcode, last_left`. Это даёт быстрый серверный поиск без обращения к Poster на каждый ввод и работу офлайн (кэш на клиенте).

### 3.2 Поиск (UX) — переиспользуем паттерн `ProductPicker.tsx`
Компонент **`IngredientPicker`** (зеркало `ProductPicker`):
- Поле поиска: подстрока по `name` (case-insensitive, экранирование `%`/`_`), **и по `barcode`** (точное/префикс) — чтобы можно было сканировать ШК из накладной/упаковки.
- Фильтр по **категории ингредиентов** (аккордеон), сортировка по имени.
- Пагинация (как в ProductPicker — `PAGE_SIZE 500`, подгрузка).
- У каждой строки: имя, категория, **единица** (`formatProductUnitUk(unit)` → кг/г/л/мл/шт), подсказка «на складі: N» (из `last_left`/снапшота) — опц.
- Запрет дублей: один ингредиент в акте = одна строка (повторный выбор фокусирует существующую).

**Маршрут:** `GET /api/supply/ingredients?q=<текст>&category_id=<id>&limit=60` → `{ ingredients: IngredientRow[] }`.
`IngredientRow = { id, name, category_id, category_name, unit, barcode }`.

### 3.3 Примеры поиска
- `q=борош` → «Борошно в/г», «Борошно житнє».
- `q=482000123456` (ШК) → точное совпадение по `barcode`.
- Пустой `q` + категория «Бакалія» → все ингредиенты категории.

---

## 4. Поиск поставщика

### 4.1 Синхронизация
Таблица-зеркало **`feedbackgb.suppliers_cache`** (`supplier_id, name, address, phone, synced_at, is_active`) из `storage.getSuppliers` (ночью + кнопка «оновити» у админа).

### 4.2 UX
- Поле «Постачальник» → модалка поиска: подстрока по `name` (и по телефону — опц.).
- Выбор из списка; **создание нового поставщика продавцом не предусмотрено** (во избежание дублей справочника). Если нужного нет — вариант «Інший / не знайдено» с текстовой заметкой для админа; админ заводит поставщика в Poster и привязывает при ревью. (Решение — §11, открытый вопрос.)
- **Маршрут:** `GET /api/supply/suppliers?q=<текст>&limit=30` → `{ suppliers: {id,name}[] }`.

---

## 5. Единицы измерения ингредиентов

### 5.1 Базовые единицы Poster
`ingredient_unit` ∈ `kg` (вес), `l` (объём), `p` (штуки). Встречаются и `g`/`ml` у мелких позиций. Количество `num` в `createSupply` — **в базовой единице ингредиента**.

### 5.2 Отображение и правила ввода
| Poster unit | Показ (`productUnits.ts`) | Ввод | Точность | Валидация |
|---|---|---|---|---|
| `kg` | кг | decimal | до 3 знаков | `num > 0`, ≤ разумного максимума |
| `l` | л | decimal | до 3 знаков | `num > 0` |
| `p` | шт | целое | 0 знаков | `num` целое `> 0` |
| `g` | г | decimal/целое | — | конвертация в `kg` (÷1000) перед записью, если база `kg` |
| `ml` | мл | — | — | конвертация в `l` (÷1000), если база `l` |

### 5.3 Вспомогательный ввод (конвертация)
Накладная часто в граммах/единицах упаковки, а ингредиент в Poster — в `kg`. UI:
- Поле количества + **переключатель единицы**: базовая (кг) или вспомогательная (г). Введённое в «г» показывается, но на запись конвертируется в базовую (`25000 г → 25 kg`).
- Для `p` переключателя нет (штуки целые).
- Все значения нормализуются **к базовой единице ингредиента** и только так уходят в `createSupply`. Коэффициент и исходный ввод сохраняем в `supply_lines` (для аудита: «введено 25000 г = 25 кг»).

### 5.4 Примеры
- Борошно (`kg`): ввод «25» кг → `num = 25`.
- Дріжджі (`kg`), на накладной 500 г → ввод «500» в режиме «г» → `num = 0.5`.
- Пакет (`p`): ввод «500» шт → `num = 500` (дробное запрещено).

---

## 6. Граф маршрута (визуальная схема)

### 6.1 Пошаговый маршрут продавца
```mermaid
flowchart TD
  A([Головна]) --> B[🛍️ Продукція магазину]
  B --> C[🧾 Постачання]
  C --> D{Є чернетки?}
  D -- так --> D1[Відкрити чернетку / Нова]
  D -- ні --> E
  D1 --> E[Нова накладна]
  E --> F[Обрати магазин<br/>домашній/заміна]
  F --> G[📷 Фото накладної<br/>1..N, стиснення на клієнті]
  G --> H[➕ Додати позицію]
  H --> I[Пошук інгредієнта<br/>назва / штрих-код]
  I --> J[Кількість + одиниця<br/>+ сума рядка]
  J --> K{Ще позиція?}
  K -- так --> H
  K -- ні --> L[Обрати постачальника<br/>пошук]
  L --> M[Дата поставки]
  M --> N{Валідація клієнта}
  N -- помилки --> E
  N -- ок --> O{Онлайн?}
  O -- так --> P[POST /api/supply<br/>submit_supply]
  O -- ні --> Q[Зберегти в чергу offline<br/>IndexedDB]
  Q --> R[(Фонова синхронізація)]
  R --> P
  P --> S[Статус: На перевірці]
  S --> T{Рішення адміна}
  T -- Повернути --> U[needs_correction + нотатка] --> E
  T -- Підтвердити --> V[verified → job у чергу Poster]
  V --> W[Worker: storage.createSupply]
  W --> X([Статус: Проведено · supply_id])
```

### 6.2 Sequence — создание и запись (онлайн)
```mermaid
sequenceDiagram
  autonumber
  participant S as Продавець (Mini App)
  participant U as /api/supply/uploads
  participant A as /api/supply (submit_supply)
  participant DB as supabase feedbackgb
  participant Adm as Адмін
  participant W as Worker supply-poster
  participant P as Poster
  S->>U: POST фото (jpeg/webp ≤2МБ) × N
  U-->>S: upload_id × N
  S->>A: POST акт {store, supplier_id, lines[], upload_ids[], client_submission_id, payload_sha256}
  A->>DB: submit_supply() → supplies(submitted)
  A-->>S: {supply_id, status: submitted}  (ідемпотентно за client_submission_id)
  Adm->>DB: review_supply(verified)
  DB->>DB: enqueue supply_poster_jobs(pending)
  W->>DB: claim_supply_poster_job() (SKIP LOCKED)
  W->>P: storage.createSupply(...)
  alt відповідь отримана
    P-->>W: response = supply_id
    W->>DB: poster_supply_id, state=posted
  else таймаут/невизначено
    W->>DB: state=uncertain
    W->>P: getSupplies(dateFrom..dateTo) — звірка
    alt знайдено нашу поставку
      W->>DB: прив'язати supply_id, state=posted
    else не знайдено
      W->>DB: state=retryable_failed (повтор з backoff)
    end
  end
```

### 6.3 Состояния акта и задачи (state machine)
```mermaid
stateDiagram-v2
  [*] --> draft: чернетка (offline/локально)
  draft --> queued_offline: немає мережі
  queued_offline --> submitted: синхронізація
  draft --> submitted: POST онлайн
  submitted --> needs_correction: адмін повернув
  needs_correction --> submitted: нова ревізія (revision+1)
  submitted --> verified: адмін підтвердив
  verified --> posting: job claimed
  posting --> posted: createSupply ок
  posting --> uncertain: нема відповіді
  uncertain --> posted: getSupplies підтвердив
  uncertain --> posting: повтор
  posting --> failed: вичерпано спроби / помилка даних
  failed --> posting: ручний повтор адміном
  posted --> [*]
```

---

## 7. Контракты API (эндпоинты)

| Метод/путь | Вход | Выход | Доступ |
|---|---|---|---|
| `GET /api/supply/stores` | — | `{home_store, replacement_stores[]}` | seller |
| `GET /api/supply/ingredients` | `q, category_id?, limit?` | `{ingredients: IngredientRow[]}` | seller |
| `GET /api/supply/suppliers` | `q, limit?` | `{suppliers: {id,name}[]}` | seller |
| `POST /api/supply/uploads` | фото (multipart/base64), `store_id` | `{upload_id, expires_at}` | seller (права на магазин) |
| `POST /api/supply` | тело акта (ниже) | `{supply_id, status}` | seller |
| `GET /api/supply/mine` | `offset?` | `{items[], has_more}` | seller |
| `GET /api/supply/[id]` | — | акт + позиции + фото + статусы | seller (владелец/права) |
| `GET /api/admin/supply/queue` | фильтры | очередь | admin |
| `POST /api/admin/supply/[id]/review` | `{status, note?, supplier_id?}` | `{ok}` | admin |
| worker `supply-poster` (cron/on-approve) | — | — | service |

**Тело `POST /api/supply`:**
```json
{
  "client_submission_id": "uuid",
  "store_id": 18,
  "supplier_id": 14,
  "supply_date": "2026-11-30",
  "comment": "необязательно",
  "upload_ids": ["uuid", "uuid"],
  "lines": [
    { "ingredient_id": 1,  "num": 25,  "input_unit": "kg", "input_num": 25,    "sum": 1250.00 },
    { "ingredient_id": 87, "num": 0.5, "input_unit": "g",  "input_num": 500,   "sum": 90.00 }
  ],
  "payload_sha256": "<hex64>"
}
```
`num` — всегда в базовой единице ингредиента; `input_unit/input_num` — что ввёл продавец (аудит/конвертация).

---

## 8. Валидация (клиент + сервер)

**Клиент (блокирует отправку):**
- выбран магазин из разрешённых; дата не в будущем и не старше N дней (напр. 14);
- ≥ 1 позиция; по каждой `num > 0`, `sum ≥ 0`; для `p` — `num` целое;
- выбран поставщик (или явно «не знайдено» + заметка);
- ≥ 1 фото накладной; каждое ≤ 2 МБ, mime jpeg/png/webp;
- нет дублей ингредиентов.

**Сервер (RPC `submit_supply`, авторитетно):**
- сессия seller/admin; `store_id` ∈ домашний ∪ активные `seller_store_permissions` (иначе `forbidden`); `source` проставляется сервером;
- идемпотентность по `client_submission_id` (повтор с тем же `payload_sha256` → тот же `supply_id`; иной payload → `idempotency_conflict`);
- все `ingredient_id` существуют в `v_ingredients`; `num`/`sum` в допустимых границах; единицы соответствуют ингредиенту;
- `upload_ids` принадлежат этому пользователю/магазину, не истекли, не заклеймлены;
- после `verified` правка продавцом запрещена (`verified_revision_requires_admin`);
- запись в Poster — только `service_role` воркером.

---

## 9. Офлайн-режим

Переиспользуем `src/lib/offlineDb.ts` (IndexedDB) и клиентское сжатие `photoCompression.ts`.

- **Черновик** сохраняется локально на каждом шаге (магазин, фото-блобы, позиции, поставщик, дата) — переживает закрытие апки.
- Фото сжимаются и хранятся как blob в IndexedDB до отправки.
- При «Надіслати» без сети: акт кладётся в **локальную очередь отправки** со статусом `queued_offline` и собственным `client_submission_id` (генерится на клиенте заранее — он же гарантирует идемпотентность при повторной синхронизации).
- **Фоновая синхронизация** при появлении сети / повторном открытии: сначала загружаются фото (`uploads`) → затем `POST /api/supply`. Порядок строго такой (нельзя слать акт без upload_id).
- Конфликты: если сервер вернул `idempotency_conflict` (тот же `client_submission_id`, другой payload) — показываем «акт уже надіслано/змінено», предлагаем открыть существующий.
- Индикатор в «Мої акти»: `чернетка` / `в черзі (offline)` / `надіслано`.

---

## 10. Очередь, идемпотентность, одновременные отправки

### 10.1 Клиентская очередь отправки
- Один `client_submission_id` на акт (UUID, создаётся при старте черновика).
- Повторные тапы «Надіслати» → один и тот же id → сервер не создаёт дубль.
- Несколько актов в офлайне → очередь FIFO, отправка по одному; при ошибке одного — остальные не блокируются (помечается `retryable`).

### 10.2 Серверная идемпотентность
- `supplies.client_submission_id` — `UNIQUE`. `submit_supply` при совпадении возвращает существующий `supply_id` (если payload идентичен) либо `idempotency_conflict`.
- `pg_advisory_xact_lock` по ключу `store:supplier:date:hash` на время вставки — защита от гонок одновременных отправок одного акта с разных вкладок/устройств.

### 10.3 Очередь записи в Poster (`supply_poster_jobs`) — одновременность
- Статусы: `pending → sending → posted | retryable_failed | permanent_failed | uncertain` (зеркало `utility_delivery_jobs`).
- Воркер клеймит задачи `FOR UPDATE SKIP LOCKED` + `locked_until` — несколько параллельных воркеров/инвокаций **не возьмут одну задачу дважды**.
- Перед `createSupply`: проверка, что `poster_supply_id` ещё не проставлен (иначе `posted`, выходим).
- **Анти-дубль при `uncertain`** (ответ Poster не дошёл): `getSupplies(dateFrom=date, dateTo=date)` + сверка по `supplier_id/storage_id/позициям` → если наша поставка уже есть, привязываем `supply_id` и `posted`; иначе — повтор с экспоненциальным backoff.
- Бэкофф: `next_attempt_at = now + min(2^attempts, 30) min`; предел попыток (напр. 6) → `permanent_failed` + алерт админу.

### 10.4 Одновременные отправки сообщений/уведомлений
- Уведомления (в Telegram продавцу/админу о смене статуса) — через свою job-очередь с `claim … SKIP LOCKED`, идемпотентно по `(submission_id,event)`; ретраи с backoff; одно событие = одно сообщение даже при параллельных воркерах.

---

## 11. Критерии приёмки (acceptance)

**Выбор ингредиентов / поиск:**
- [ ] Поиск по названию и по штрих-коду возвращает корректные ингредиенты из `v_ingredients`; результат ≤ 300 мс на кэше.
- [ ] Нельзя добавить один ингредиент дважды; единица берётся из ингредиента, не редактируется вручную.

**Единицы:**
- [ ] Для `p` ввод дробного запрещён; для `kg`/`l` допускается до 3 знаков.
- [ ] Ввод «500 г» для `kg`-ингредиента сохраняется как `num=0.5`; в аудите видно исходные «500 г».

**Поставщик/дата:**
- [ ] Поставщик выбирается из справочника; дата не в будущем, не старше лимита.

**Отправка/идемпотентность:**
- [ ] Двойной тап «Надіслати» создаёт **один** акт.
- [ ] Повтор офлайн-синхронизации не создаёт дубль (один `client_submission_id`).

**Ревью → Poster:**
- [ ] До `verified` в Poster ничего не пишется.
- [ ] После `verified` ровно один `storage.createSupply`; сохранён `poster_supply_id`.
- [ ] Сбой сети при записи (`uncertain`) + уже созданная в Poster поставка → **дубль не создаётся** (подтверждено `getSupplies`).
- [ ] Склад зачисления = склад выбранного магазина (`spot→storage`).

**Деньги/единицы (verify на staging):**
- [ ] Подтверждён формат `sum` для `createSupply` (гривни vs копейки); суммы в Poster совпадают с введёнными (пробная поставка, затем `getSupplyIngredients`).

**Офлайн:**
- [ ] Черновик (с фото) переживает перезапуск апки; отправляется при появлении сети.

**Права:**
- [ ] Продавец не может подать/просмотреть акт по чужому магазину (403).

---

## 12. Обработка ошибок (критерии)

| Ситуация | Код/статус | Поведение UI | Восстановление |
|---|---|---|---|
| Нет сети при отправке | — | «Збережено. Надішлемо автоматично» | очередь offline → автосинхрон |
| Фото > 2 МБ / неверный mime | `413`/`415` | пометить фото, не блокировать прочие | пересжать / удалить |
| `store_forbidden` | `403` | «Немає доступу до магазину» | выбрать свой магазин |
| `idempotency_conflict` | `409` | «Акт вже надіслано/змінено» | открыть существующий |
| Истёк `upload_id` | `410` | «Фото застаріло, додайте ще раз» | перезалить фото |
| Ингредиент не найден в каталоге | `422` | пометить строку | обновить каталог / убрать строку |
| Poster недоступен (worker) | — | статус остаётся `verified/queued` | ретраи с backoff |
| Poster `uncertain` | — | статус `uncertain` | `getSupplies`-сверка, затем posted/повтор |
| Исчерпаны попытки Poster | — | статус `failed` + алерт админу | ручной повтор/правка |
| Ошибка данных Poster (невалидный id/sum) | — | `permanent_failed` | правка акта → новая ревизия |

Общие правила: ошибки Poster/БД **не содержат токена**; серверные ответы — коды без утечки внутренностей; все переходы статусов пишутся в `supply_events` (аудит).

---

## 13. Схема БД (дельта к Модулю B)

К таблицам Модуля B (`supplies`, `supply_lines`, `supply_uploads`, `supply_photos`, `supply_poster_jobs`, `supply_events`, `suppliers_cache`) добавляется:
- `feedbackgb.v_ingredients` — вью/таблица каталога ингредиентов (sync из `menu.getIngredients`).
- В `supply_lines`: `item_type` фиксировано `1` (ингредиент); поля `input_unit text`, `input_num numeric` (исходный ввод до конвертации), `unit text` (базовая единица).
RLS + гранты только `service_role`, как во всех `feedbackgb`-воркфлоу.

---

## 14. Открытые вопросы

1. Формат `sum` в `createSupply` (гривни/копейки) — подтвердить на staging. *(блокер записи)*
2. Если поставщика нет в справочнике — разрешить продавцу выбрать «Інший» + заметка (админ привяжет), или жёстко только из списка?
3. Склад зачисления всегда = склад магазина продавца? (да/нет)
4. Нужен ли учёт НДС/`tax_id` в строках (на чтении он есть) или суммы брутто без разбивки?
5. Лимит давности даты накладной (предлагаю 14 дней).

---

*Документ описывает дизайн. Реализация — после подтверждения §14 (формат денег — обязательно) в рамках фазы подключения реальных методов Poster.*
