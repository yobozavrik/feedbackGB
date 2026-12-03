-- Daily 15:00 (Kyiv) stock snapshot per store (docs/STOCK_1500_PLAN_2026-12-03.md).
-- An external scheduler calls /api/cron/stock-daily at 15:00, 15:05 and 15:10;
-- each run fills only the stores still missing (or failed) for the day. Sellers
-- see the latest `ok` snapshot of a store they are attached to and download it
-- as PDF. Rows older than 7 days are deleted by the same cron. Apply to
-- feedbackgb only.
--
-- status:
--   ok               — leftovers read from Poster; `data` holds categories/totals
--   storage_unmapped — the store has no single confirmed Poster storage
--   failed           — Poster did not answer; a later run of the day retries
begin;

create table if not exists feedbackgb.stock_daily_snapshots (
  store_id integer not null references categories.spots(spot_id),
  -- Kyiv calendar date the snapshot belongs to.
  snapshot_date date not null,
  status text not null check (status in ('ok','storage_unmapped','failed')),
  storage_id integer,
  -- Real moment the leftovers were read (seconds after 15:00, or a retry).
  taken_at timestamptz not null,
  -- {categories:[{category_id,category_name,items:[{product_id,name,unit,quantity}]}],
  --  total_items, total_in_stock}
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  attempts integer not null default 1 check (attempts > 0),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (store_id, snapshot_date)
);

create index if not exists stock_daily_snapshots_date_idx
  on feedbackgb.stock_daily_snapshots (snapshot_date);

-- One row per day: guards the seller notification so the 3 runs of a day
-- notify at most once (claimed with `notified_at is null` compare-and-set).
create table if not exists feedbackgb.stock_daily_runs (
  snapshot_date date primary key,
  notified_at timestamptz,
  notified_count integer,
  created_at timestamptz not null default now()
);

alter table feedbackgb.stock_daily_snapshots enable row level security;
alter table feedbackgb.stock_daily_runs enable row level security;
revoke all on feedbackgb.stock_daily_snapshots from public, anon, authenticated;
revoke all on feedbackgb.stock_daily_runs from public, anon, authenticated;
grant select, insert, update, delete on feedbackgb.stock_daily_snapshots to service_role;
grant select, insert, update, delete on feedbackgb.stock_daily_runs to service_role;

commit;
