# Срез остатков 15:00 — механизм проверки и 20 нештатных ситуаций

**Дата:** 2026-12-05. **Касается:** `GET /api/cron/stock-daily` (feedback-app), таблицы
`feedbackgb.stock_daily_snapshots`, `stock_daily_runs`, `notifications`.
Связано: [STOCK_1500_PLAN_2026-12-03.md](STOCK_1500_PLAN_2026-12-03.md),
[VPS_MIGRATION_PLAN_2026-12-01.md](VPS_MIGRATION_PLAN_2026-12-01.md) §6.1.

**Обновлено 2026-12-05 (вечер):** Берегомет (store 24) исключён из «Залишків»
(`STOCK_EXCLUDED_STORE_IDS`), минусовые остатки подсвечены в приложении и PDF; аудит учитывает
исключённые магазины (§2, уровень B). Ниже в §1–§4 описан код до этого изменения.

Код не менялся. Всё ниже — проверка по чтению кода (`src/lib/stockDaily.ts`,
`src/lib/stock.ts`, `src/app/api/cron/stock-daily/route.ts`) и SQL, прогнанный на проде
только на чтение.

---

## 1. Как работает срез (что проверяем)

1. Планировщик вызывает эндпоинт в 15:00, 15:05, 15:10 по Киеву. Сейчас это задачи Claude на ПК
   владельца, с 08.12 планируется cron-job.org.
2. Окно — 15:00–15:29 по Киеву. Вне окна ответ `{"ok":true,"skipped":true,"reason":"kyiv_time=HH:MM"}`.
   `?force=1` запускает вне окна, `&final=1` делает запуск финальным.
3. Каждый запуск снимает только магазины без строки за сегодня или со статусом `failed`.
   Каталог Poster грузится один раз, без кэша. Склад магазина берётся из `access.getSpots`
   (ровно один склад у точки), остатки из `storage.getStorageLeftovers`.
4. Строки пишутся одним upsert **после** обхода всех магазинов.
5. Рассылка: если `failed = 0` или запуск финальный (минута ≥ 10), то CAS по
   `stock_daily_runs.notified_at`, затем вставка в `notifications` всем активным продавцам
   (домашний магазин или действующее право замены), затем `notified_count`.
6. Хранится 7 дней, старее удаляется в каждом запуске.

---

## 2. Механизм проверки — три уровня

### Уровень A. Ответ эндпоинта (сразу после вызова)

Проверяет тот, кто вызывает: задача Claude сейчас, cron-job.org потом.

| Ответ | Значит | Действие |
|---|---|---|
| `200`, `result.failed = 0`, `notify = sent` | норма | — |
| `200`, `failed > 0`, `notify = waiting_retry` | Poster не ответил по части магазинов | ждать повтор 15:05 / 15:10 |
| `200`, `skipped`, `kyiv_time=…` | вызов вне окна | норма для теста; в 15:0x — часы планировщика/часовой пояс неверны |
| `401` | секрет не совпадает | обновить секрет у планировщика, повтор бессмысленен |
| `3xx` | сменился адрес (переезд) | обновить URL; у cron-job.org выключить «3xx = успех» |
| `503 poster_not_configured` / `db_error` | нет env на проде | проверить переменные окружения и Redeploy |
| `500 db_error:*` | Supabase не принял запись | проверить Supabase, затем `?force=1&final=1` |
| `504` / таймаут | функция не уложилась в 300 с, **ничего не записано** | повтор; см. ситуацию 9 |

### Уровень B. SQL-аудит по базе (в 15:20 по Киеву, после финального запуска)

Один запрос, только чтение, отдаёт 20 проверок + 1 информационную. Уровни:
**CRIT** — продавцы получили неверное или ничего, чинить сегодня; **WARN** — разобраться;
**INFO** — для сведения.

| ID | Уровень | Что проверяет | Ловит ситуации |
|---|---|---|---|
| C01 | CRIT | за день есть хоть одна строка | 1, 2, 3, 9, 15 |
| C02 | CRIT | у каждого активного магазина есть строка | 9, 16 |
| C03 | CRIT | нет `failed` | 6, 7 |
| C04 | WARN | `storage_unmapped` нет ни у кого, кроме исключённых (store 24 Берегомет) | 11, 12, 13 |
| C05 | CRIT | у `ok` есть позиции (`total_items > 0`) | 10 |
| C06 | CRIT | у `ok` не все остатки нулевые (`total_in_stock > 0`) | 8 |
| C07 | WARN | у всех `ok` одинаковое число позиций (каталог общий — сейчас 332) | 10 |
| C08 | WARN | число позиций не изменилось больше чем на 5% против вчера | 10 |
| C09 | WARN | позиций в наличии не меньше половины вчерашнего | 8 |
| C10 | WARN | данные магазина не копия вчерашних | 14 |
| C11 | CRIT | нет двух магазинов с одним складом или одинаковыми данными | 12 |
| C12 | WARN | склад магазина не сменился против вчера | 12 |
| C13 | WARN | снято в окне 15:00–15:29 (не ручной `force` в другое время) | 4, 17 |
| C14 | CRIT | рассылка заявлена (`notified_at` есть) | 1, 2, 3, 6 |
| C15 | CRIT | рассылка дошла до конца (`notified_count > 0`) | 5, 18 |
| C16 | CRIT | уведомлений в базе = заявлено, без дублей | 5, 19 |
| C17 | WARN | получили все продавцы, кому положено **сейчас** | 18 |
| C18 | CRIT | заголовок «готові», а не «не вдалося отримати» | 7 |
| C19 | WARN | рассылка до 15:15 | 4, 17 |
| C20 | WARN | в хранении нет дат старше 7 дней | 20 |
| I01 | INFO | у каких магазинов были повторы (`attempts > 1`) | 6 |

**Как запускать.** Инструмент `mcp__supabase-coolify__execute_sql` (или SQL-редактор Supabase).
Пустая строка в первой строке `p` = сегодня по Киеву; для другой даты подставить `'2026-12-05'`.
Важно: инструмент отклоняет запрос, если в нём есть символ «;» **где угодно**, даже внутри
строки, — в запросе ниже его нет, не добавлять. `array[24]` — магазины, исключённые из
«Залишків» (должен совпадать с `STOCK_EXCLUDED_STORE_IDS` в `feedback-app/src/lib/stock.ts`):
их не ждут в срезе (C02), им можно быть без склада (C04), их продавцов без других магазинов
не ждут в рассылке (C17). Запрос верен и до, и после выкладки исключения.

```sql
with p as (
  select coalesce(nullif('','')::date, (now() at time zone 'Europe/Kyiv')::date) d,
         array[24]::int[] excluded
),
act as (select id, name from feedbackgb.v_stores, p where is_active and id <> all(p.excluded)),
t as (select s.* from feedbackgb.stock_daily_snapshots s, p where s.snapshot_date = p.d),
y as (select s.* from feedbackgb.stock_daily_snapshots s, p where s.snapshot_date = p.d - 1),
r as (select x.* from feedbackgb.stock_daily_runs x, p where x.snapshot_date = p.d),
n as (select x.* from feedbackgb.notifications x, p where x.type = 'stock.snapshot_ready' and x.payload->>'date' = p.d::text),
sellers as (
  select u.id from feedbackgb.users u, p
  where u.role = 'seller' and u.is_active
    and ((u.store_id is not null and u.store_id <> all(p.excluded))
         or exists (select 1 from feedbackgb.seller_store_permissions sp where sp.seller_id = u.id and sp.revoked_at is null and sp.store_id <> all(p.excluded)))
),
mode_items as (select mode() within group (order by (data->>'total_items')::int) m from t where status = 'ok'),
checks as (
  select 'C01' id, 'CRIT' lvl, 'срез за день существует' what,
         (select count(*) from t) > 0 ok, (select count(*) from t)::text detail
  union all
  select 'C02','CRIT','у каждого активного магазина есть строка',
         not exists (select 1 from act where id not in (select store_id from t)),
         coalesce((select string_agg(id||' '||name, ', ') from act where id not in (select store_id from t)), '-')
  union all
  select 'C03','CRIT','нет магазинов в статусе failed',
         not exists (select 1 from t where status = 'failed'),
         coalesce((select string_agg(store_id||':'||coalesce(last_error,'?')||' x'||attempts, ', ') from t where status = 'failed'), '-')
  union all
  select 'C04','WARN','без склада нет никого, кроме исключённых',
         not exists (select 1 from t, p where status = 'storage_unmapped' and store_id <> all(p.excluded)),
         coalesce((select string_agg(store_id::text, ', ') from t, p where status = 'storage_unmapped' and store_id <> all(p.excluded)), '-')
  union all
  select 'C05','CRIT','у ok-магазина есть позиции',
         not exists (select 1 from t where status = 'ok' and coalesce((data->>'total_items')::int, 0) = 0),
         coalesce((select string_agg(store_id::text, ', ') from t where status = 'ok' and coalesce((data->>'total_items')::int, 0) = 0), '-')
  union all
  select 'C06','CRIT','у ok-магазина не все остатки нулевые',
         not exists (select 1 from t where status = 'ok' and coalesce((data->>'total_in_stock')::int, 0) = 0),
         coalesce((select string_agg(store_id::text, ', ') from t where status = 'ok' and coalesce((data->>'total_in_stock')::int, 0) = 0), '-')
  union all
  select 'C07','WARN','у всех ok-магазинов одинаковое число позиций',
         not exists (select 1 from t, mode_items where status = 'ok' and (data->>'total_items')::int <> mode_items.m),
         'норма='||coalesce((select m::text from mode_items),'?')||' | отличаются: '||coalesce((select string_agg(store_id||'='||(data->>'total_items'), ', ') from t, mode_items where status = 'ok' and (data->>'total_items')::int <> mode_items.m), '-')
  union all
  select 'C08','WARN','число позиций не прыгнуло против вчера (>5%)',
         not exists (select 1 from t join y using (store_id) where t.status = 'ok' and y.status = 'ok'
                     and abs((t.data->>'total_items')::int - (y.data->>'total_items')::int) > 0.05 * greatest((y.data->>'total_items')::int, 1)),
         coalesce((select string_agg(store_id||': '||(y.data->>'total_items')||'→'||(t.data->>'total_items'), ', ') from t join y using (store_id)
                   where t.status = 'ok' and y.status = 'ok' and abs((t.data->>'total_items')::int - (y.data->>'total_items')::int) > 0.05 * greatest((y.data->>'total_items')::int, 1)), '-')
  union all
  select 'C09','WARN','позиций в наличии не меньше половины вчерашнего',
         not exists (select 1 from t join y using (store_id) where t.status = 'ok' and y.status = 'ok'
                     and (t.data->>'total_in_stock')::int < 0.5 * (y.data->>'total_in_stock')::int),
         coalesce((select string_agg(store_id||': '||(y.data->>'total_in_stock')||'→'||(t.data->>'total_in_stock'), ', ') from t join y using (store_id)
                   where t.status = 'ok' and y.status = 'ok' and (t.data->>'total_in_stock')::int < 0.5 * (y.data->>'total_in_stock')::int), '-')
  union all
  select 'C10','WARN','данные не копия вчерашних',
         not exists (select 1 from t join y using (store_id) where t.status = 'ok' and y.status = 'ok' and t.data->'categories' = y.data->'categories'),
         coalesce((select string_agg(store_id::text, ', ') from t join y using (store_id) where t.status = 'ok' and y.status = 'ok' and t.data->'categories' = y.data->'categories'), '-')
  union all
  select 'C11','CRIT','нет двух магазинов с одним складом или одинаковыми данными',
         not exists (select 1 from t a join t b on a.store_id < b.store_id where a.status = 'ok' and b.status = 'ok'
                     and (a.storage_id = b.storage_id or a.data->'categories' = b.data->'categories')),
         coalesce((select string_agg(a.store_id||'='||b.store_id, ', ') from t a join t b on a.store_id < b.store_id where a.status = 'ok' and b.status = 'ok'
                   and (a.storage_id = b.storage_id or a.data->'categories' = b.data->'categories')), '-')
  union all
  select 'C12','WARN','склад магазина не сменился против вчера',
         not exists (select 1 from t join y using (store_id) where t.storage_id is distinct from y.storage_id),
         coalesce((select string_agg(store_id||': '||coalesce(y.storage_id::text,'null')||'→'||coalesce(t.storage_id::text,'null'), ', ') from t join y using (store_id) where t.storage_id is distinct from y.storage_id), '-')
  union all
  select 'C13','WARN','снято в окне 15:00–15:29 Киева (не ручной force)',
         not exists (select 1 from t where to_char(taken_at at time zone 'Europe/Kyiv', 'HH24:MI') not between '15:00' and '15:29'),
         coalesce((select string_agg(store_id||'@'||to_char(taken_at at time zone 'Europe/Kyiv','HH24:MI'), ', ') from t where to_char(taken_at at time zone 'Europe/Kyiv','HH24:MI') not between '15:00' and '15:29'), '-')
  union all
  select 'C14','CRIT','рассылка заявлена (notified_at есть)',
         exists (select 1 from r where notified_at is not null),
         coalesce((select to_char(notified_at at time zone 'Europe/Kyiv','HH24:MI:SS') from r), 'нет строки runs')
  union all
  select 'C15','CRIT','рассылка дошла до конца (count не null и > 0)',
         exists (select 1 from r where notified_at is not null and coalesce(notified_count, 0) > 0),
         coalesce((select coalesce(notified_count::text,'null') from r), 'нет строки runs')
  union all
  select 'C16','CRIT','уведомлений в базе столько же, сколько заявлено, без дублей',
         (select count(*) from n) = coalesce((select notified_count from r), -1)
           and (select count(*) from n) = (select count(distinct recipient_user_id) from n),
         'в базе '||(select count(*) from n)||', получателей '||(select count(distinct recipient_user_id) from n)||', заявлено '||coalesce((select notified_count::text from r),'null')
  union all
  select 'C17','WARN','получили все продавцы, кому положено сейчас',
         not exists (select 1 from sellers where id not in (select recipient_user_id from n)),
         'положено '||(select count(*) from sellers)||', не получили '||(select count(*) from sellers where id not in (select recipient_user_id from n))
  union all
  select 'C18','CRIT','текст уведомления «готові», а не «не вдалося»',
         not exists (select 1 from n where title not like 'Залишки на 15:00 готові%'),
         coalesce((select string_agg(distinct title, ' | ') from n), '-')
  union all
  select 'C19','WARN','рассылка до 15:15 Киева',
         coalesce((select to_char(notified_at at time zone 'Europe/Kyiv','HH24:MI') <= '15:15' from r), false),
         coalesce((select to_char(notified_at at time zone 'Europe/Kyiv','HH24:MI') from r), '-')
  union all
  select 'C20','WARN','хранение: не старше 7 дней',
         not exists (select 1 from feedbackgb.stock_daily_snapshots s, p where s.snapshot_date < p.d - 6),
         (select count(distinct snapshot_date)||' дат, самая старая '||coalesce(min(snapshot_date)::text,'-') from feedbackgb.stock_daily_snapshots)
  union all
  select 'I01','INFO','повторы (attempts>1)',
         true,
         coalesce((select string_agg(store_id||' x'||attempts, ', ') from t where attempts > 1), '-')
)
select json_agg(json_build_object('id',id,'lvl',lvl,'ok',ok,'what',what,'detail',detail) order by id) from checks
```

### Уровень C. Сторожевая проверка «ничего не случилось»

Уровни A и B выполняются на том же ПК, что и сам срез. Если ПК спит, нет ни среза, ни
проверки, и никто об этом не узнает (ситуация 1). Нужен сторож, который живёт **не там же**:

- **сейчас (до 08.12):** только вручную — если к 15:30 в Telegram/приложении нет
  «Залишки на 15:00 готові», запустить аудит или `?force=1&final=1`;
- **с cron-job.org:** включить в нём письмо при сбое задачи (HTTP ≠ 200 или таймаут);
- **постоянно (предложение, не сделано):** эндпоинт `GET /api/cron/stock-daily-audit` в
  feedback-admin по крону Vercel в 14:00 UTC (16:00 зимой / 17:00 летом по Киеву — после окна
  в любой сезон; дрейф Hobby до часа не мешает). Он выполняет проверки C01–C20 и при любом CRIT
  шлёт сообщение в Telegram-чат админов. Так срез (cron-job.org) и сторож (Vercel) не зависят друг от друга.

### Проверка самого механизма (2026-12-05, прод, только чтение)

| Дата | Результат | Почему |
|---|---|---|
| 05.12 | все 20 проверок и I01 — зелёные | штатный срез 15:00, 25 ok + Берегомет, 52 уведомления |
| 04.12 | **C13 и C19 красные** | ручной тест в 16:00: снято 16:00, рассылка 16:01 — проверки это поймали |
| 03.12 | по данным должны быть красными C13, C15, C17, C19 | запуск в 21:00, `notified_count = 0`, уведомлений 0 |

---

## 3. 20 нештатных ситуаций

Формат: что происходит → как реагирует код сейчас → какая проверка ловит → что делать.
«Пробел» — место, где код сейчас ведёт себя плохо и это стоит исправить.

### Планировщик и инфраструктура

**1. ПК владельца спит или приложение Claude закрыто в 15:00.**
Срез не запускается. При открытии приложения задача догонит с опозданием (тогда она сама
вызовет `?force=1&final=1`), продавцы получат остатки поздно и не на 15:00, а на момент запуска.
Ловят: C01, C14 (если не догнала), C13, C19 (если догнала поздно). Уровень C — единственный, кто
заметит полный пропуск. Делать: перейти на cron-job.org (08.12); до этого держать ПК включённым.

**2. cron-job.org (после 08.12) не вызвал или вызвал не в том часовом поясе.**
Если пояс UTC вместо Europe/Kyiv, вызов в 15:00 UTC = 17:00 Киева → `skipped kyiv_time=17:00`,
ответ 200, cron-job.org считает успехом. Среза нет. Ловят: C01, C14. В ответе `skipped` в 15:0x
— явный признак. Делать: в задаче cron-job.org пояс Europe/Kiev; первую неделю смотреть историю ответов.

**3. Переезд на VPS (январь 2027): адрес или секрет сменился.**
Старый адрес отдаёт 3xx/404 или старый `CRON_SECRET` даёт 401. cron-job.org по умолчанию может
считать 3xx успехом. Ловят: уровень A (код ответа), C01. Делать: план переезда §6.1 п.1 —
сменить URL и секрет в cron-job.org в тот же час, что и DNS; первую 15:00 после переезда проверить аудитом.

**4. Кто-то вручную вызвал `?force=1` до 15:00 (например, в 12:00 «проверить»).**
Пробел: появятся строки `ok` за сегодня со снимком на 12:00. Штатный запуск в 15:00 снимает
только отсутствующие и `failed` — эти магазины **пропустит**, и продавцы получат остатки на 12:00
под заголовком «на 15:00». Если `final=1` — рассылка уйдёт в 12:00. Ловят: C13, C19.
Делать: никогда не тестировать с `force` в день среза (правило в §6.1 плана переезда);
исправление в коде — в окне 15:00 пересобирать строки с `taken_at` раньше 15:00 по Киеву.

**5. Рассылку «забрали», но вставка уведомлений упала.**
Пробел: `claimNotify` сначала ставит `notified_at`, потом вставляет в `notifications`.
Если вставка упала (Supabase моргнул), эндпоинт вернёт 500, а все следующие запуски увидят
`notified_at` и ответят `already_sent`. Продавцы не получат ничего, и повтор это не исправит.
Ловят: C15 (`notified_count` = null), C16 (в базе 0 при заявленном null). Делать вручную:
`update feedbackgb.stock_daily_runs set notified_at = null where snapshot_date = '<дата>'`
и `?force=1&final=1`. Исправление в коде: при ошибке вставки вернуть `notified_at` в null.

**6. Poster недоступен в 15:00, к 15:05 поднялся.**
Штатно: 15:00 → `failed`, `waiting_retry`; 15:05 перебирает только `failed`, при успехе
рассылает. Ловит: I01 (attempts = 2) — для сведения, CRIT нет. Делать: ничего.

**7. Poster лежит всё окно 15:00–15:10.**
В 15:10 запуск финальный: рассылка уходит с заголовком «Залишки на 15:00 не вдалося отримати»
(если ни один магазин не ok) или «готові» для части. Строки `failed` после 15:29 сами **не
повторяются** — окно закрыто. Ловят: C03, C18. Делать: когда Poster поднимется,
`?force=1&final=1` — снимет только `failed`, повторной рассылки не будет (`already_sent`);
предупредить продавцов в чате.

**8. Poster вернул пустой список остатков `[]` для склада.**
Пробел: проверяется только «это массив», пустой массив проходит. Все 332 позиции станут 0,
статус `ok`, продавец видит «ничего нет на складе» и может не заказать хлеб. Ловят: C06, C09.
Делать: перезапросить магазин (`update … set status='failed'` по нему и `?force=1&final=1`);
исправление в коде — пустой ответ остатков считать `poster_unavailable`.

**9. Poster медленный: каждый запрос по ~20 с.**
26 магазинов × 2 запроса при параллельности 4 — около 260 с при лимите функции 300 с, плюс каталог.
Пробел: строки пишутся одним upsert **после** обхода всех магазинов. Если функцию убьют по
таймауту, не запишется **ничего**, даже успешные магазины. Следующий запуск начнёт сначала.
Ловят: уровень A (504), C01/C02. Делать: повтор вне окна; исправление в коде — писать
строки порциями по мере готовности.

**10. В Poster поменяли меню (скрыли категорию, добавили 40 товаров).**
Число позиций у всех магазинов меняется одинаково — это не сбой, но C08 загорится. Если
изменилось только у одного магазина — это уже сбой (каталог общий). Ловят: C07 (разное между
магазинами — подозрительно), C08 (скачок против вчера — проверить, было ли изменение меню), C05.
Делать: спросить, меняли ли меню; если да — WARN закрыть.

### Данные магазинов и складов

**11. Открылся новый магазин, в Poster склад не привязан.**
Магазин активен в `v_stores` → получит `storage_unmapped`, продавцы увидят «немає даних».
Ловит: C04 (новый id не в списке известных). Делать: привязать склад к точке в Poster.

**12. В Poster к точке привязали второй склад или перепутали склады.**
Второй склад → `storage_unmapped` (код требует ровно один). Перепутали → магазин показывает
чужие остатки со статусом `ok`. Ловят: C04, C11 (один склад у двух магазинов или одинаковые
данные), C12 (склад сменился против вчера). Делать: сверить привязку в Poster → Склады.

**13. `access.getSpots` вернул ответ без списка точек.**
Пробел: код трактует это как «склад не привязан» (`storage_unmapped`), а не «Poster
недоступен». Такие магазины не считаются `failed` и **не повторяются**; если так у всех,
уйдёт «не вдалося отримати», но без повторов. Ловит: C04 (сразу много неизвестных). Делать:
`update … set status='failed'` по этим магазинам и `?force=1&final=1`.

**14. Poster отдал устаревшие остатки (его собственный кэш / задержка синхронизации кассы).**
Данные магазина совпадают со вчерашними до последней цифры. При ~2700 изменённых количествах
в обычный день это почти невозможно. Ловит: C10. Делать: перезапросить магазин.

**15. Магазин закрыт (санитарный день, отключение света), касса не синхронизировалась.**
Остатки = вчерашний вечер, это правда, а не сбой. Ловит: C10 (WARN). Делать: подтвердить
у управляющего и закрыть.

**16. Магазин деактивировали или активировали посреди дня.**
Деактивированный не попадает в срез — норма. Активированный после 15:10 не попадёт до завтра.
Ловит: C02 (активен сейчас, а строки нет). Делать: `?force=1&final=1` снимет только его.

### Уведомления и люди

**17. Двойной планировщик: cron-job.org и задача Claude одновременно (неделя переключения).**
Строки не задублируются (upsert по `store_id, snapshot_date`), рассылка одна (CAS). Если оба
запуска пересеклись по времени, Poster получит двойную нагрузку. Если задача Claude догнала
поздно с `force` — см. 4. Ловят: C13, C16 (дубли уведомлений). Делать: после первого успешного
дня на cron-job.org отключить `stock-cut-daily`.

**18. Новый продавец добавлен после рассылки / у продавца нет домашнего магазина и права замены.**
Не получит уведомление — по правилам так и должно быть, но продавец «ничего не видел».
Ловит: C17 (WARN). C15 ловит крайний случай `notified_count = 0` (как 03.12): никому не ушло.
Делать: проверить `users.store_id` и права замены.

**19. Повторный запуск после ручного сброса `notified_at`.**
Если сбросить `notified_at`, когда уведомления уже вставлены, продавцы получат второе.
Ловит: C16 (получателей меньше, чем строк). Делать: сбрасывать `notified_at` только когда
C16 показывает «в базе 0».

**20. Очистка не работает или работает слишком много.**
Если ни один запуск не прошёл несколько дней — старые строки не удаляются (не страшно).
Если часы сервера сбиты — удалятся свежие дни, продавцы потеряют прошлые срезы.
Ловит: C20 (старые даты остались); пропажу вчерашнего ловят C08–C12 через пустой `y`
(сравнивать не с чем — проверки молча проходят, поэтому смотреть деталь C20: число дат).

---

## 4. Найденные пробелы в коде (сводка)

Ничего из этого сегодня не сработало, все — по чтению кода.

| # | Где | Пробел | Последствие | Предлагаемое исправление |
|---|---|---|---|---|
| П1 | `stockDaily.ts` `claimNotify` → `insertNotifications` | метка рассылки ставится до вставки | сбой вставки = продавцы без уведомления навсегда (сит. 5) | при ошибке вставки вернуть `notified_at = null` |
| П2 | `stock.ts` остатки | пустой массив остатков = все нули, статус ok | ложное «ничего нет» (сит. 8) | `leftovers.length === 0` → `poster_unavailable` |
| П3 | `stockDaily.ts` отбор `todo` | `force` до 15:00 занимает день | срез на 12:00 под видом 15:00 (сит. 4) | в окне пересобирать строки с `taken_at` до 15:00 |
| П4 | `stockDaily.ts` upsert | запись одной пачкой в конце | таймаут = потеря всего (сит. 9) | upsert по мере готовности магазина |
| П5 | `stock.ts` `resolveStorageId` | битый ответ точек = «нет склада» | не повторяется (сит. 13) | не-массив → ошибка → `failed` |
| П6 | планировщик | срез и проверка на одном ПК | пропуск никто не видит (сит. 1) | cron-job.org + сторож в feedback-admin |
| П7 | `stock.ts` количество | нечисловое количество молча = 0 | редкое искажение одной позиции | логировать и считать `poster_unavailable` |

## 5. Регламент

1. **Каждый день до 08.12:** задачи Claude делают срез и шаг 4 (SQL); в итоге задачи смотреть
   число ok / без склада / рассылку.
2. **С 08.12 (cron-job.org):** включить в нём письмо при сбое; аудит (уровень B) — ежедневно
   в 15:20, пока нет сторожа в коде.
3. **Любой CRIT** — чинить в тот же день, до закрытия магазинов. **WARN** — разобраться
   в течение дня и записать причину. Если причина нормальная (меню поменяли, магазин закрыт) —
   закрыть.
4. **Переезд на VPS:** первую 15:00 на новом сервере проверить всем аудитом; Vercel не
   выключать, пока аудит не зелёный (план переезда, фаза 6).

## 6. Исключённые магазины и минусовые остатки (2026-12-05)

- **Берегомет (store 24) исключён из «Залишків»** константой `STOCK_EXCLUDED_STORE_IDS`
  (`feedback-app/src/lib/stock.ts`): не попадает в срез 15:00, не показывается в выборе
  магазина (ни продавцу, ни админу), запросы `/api/stock/*` по нему отвечают
  `404 store_excluded`, его продавцы без других магазинов не получают уведомление (на 05.12 таких 0).
  Списания хлеба это не затрагивает. Старые строки Берегомета уйдут сами через 7 дней.
  Чтобы вернуть магазин — убрать id из константы **и** из `array[24]` в аудите.
- **Минусовые остатки** (количество < 0 — в Poster продано больше, чем оприходовано) выделяются
  спокойным красным: розовая подложка строки `#FDE8E8` и текст `#BA1A1A` (цвета `danger-soft` /
  `danger` приложения). Над списком и в начале PDF — плашка «Від’ємні залишки: N — виділено
  червоним». Галочка «Показувати нульові залишки» прячет только нули, минусы видны всегда.
  На 05.12 у 25 магазинов 242 минусовые позиции (у Кварца 18).
