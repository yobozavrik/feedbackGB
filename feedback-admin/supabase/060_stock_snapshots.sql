-- Daily per-store stock snapshots (finished products, not raw ingredients).
-- Written by feedback-app /api/cron/stock-snapshot at 15:00 Kyiv.
-- Apply to the intended feedbackgb project only. No store data is seeded.
begin;

create table if not exists feedbackgb.stock_snapshots (
  id uuid primary key default gen_random_uuid(),
  store_id integer not null references categories.spots(spot_id),
  storage_id integer,
  snapshot_date date not null,
  taken_at timestamptz not null,
  source text not null default 'cron_15' check (source in ('cron_15','on_demand')),
  status text not null check (status in ('ok','storage_unmapped','poster_unavailable')),
  total_items integer not null default 0,
  total_in_stock integer not null default 0,
  created_at timestamptz not null default now(),
  unique (store_id, snapshot_date)
);
create index if not exists stock_snapshots_date_idx
  on feedbackgb.stock_snapshots (snapshot_date, store_id);

create table if not exists feedbackgb.stock_snapshot_lines (
  id uuid primary key default gen_random_uuid(),
  snapshot_id uuid not null references feedbackgb.stock_snapshots(id) on delete cascade,
  product_id integer not null,
  product_name text not null,
  category_id text,
  category_name text,
  unit text,
  quantity numeric not null default 0
);
create index if not exists stock_snapshot_lines_snapshot_idx
  on feedbackgb.stock_snapshot_lines (snapshot_id);

-- Atomically replace one store's snapshot for a day.
-- p_lines: jsonb array of {product_id, product_name, category_id, category_name, unit, quantity}.
create or replace function feedbackgb.replace_stock_snapshot(
  p_store_id integer,
  p_storage_id integer,
  p_snapshot_date date,
  p_taken_at timestamptz,
  p_source text,
  p_status text,
  p_lines jsonb
) returns uuid
language plpgsql security invoker
set search_path = feedbackgb, public, pg_catalog as $$
declare
  v_id uuid;
  v_total integer;
  v_in_stock integer;
begin
  if p_store_id is null or p_snapshot_date is null or p_taken_at is null
     or p_status not in ('ok','storage_unmapped','poster_unavailable')
     or p_source not in ('cron_15','on_demand')
     or p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'invalid_stock_snapshot';
  end if;

  select count(*)::int,
         count(*) filter (where (elem->>'quantity')::numeric > 0)::int
    into v_total, v_in_stock
    from jsonb_array_elements(p_lines) as elem;

  insert into feedbackgb.stock_snapshots
    (store_id, storage_id, snapshot_date, taken_at, source, status, total_items, total_in_stock)
  values
    (p_store_id, p_storage_id, p_snapshot_date, p_taken_at, p_source, p_status, v_total, v_in_stock)
  on conflict (store_id, snapshot_date) do update
    set storage_id = excluded.storage_id,
        taken_at = excluded.taken_at,
        source = excluded.source,
        status = excluded.status,
        total_items = excluded.total_items,
        total_in_stock = excluded.total_in_stock
  returning id into v_id;

  delete from feedbackgb.stock_snapshot_lines where snapshot_id = v_id;

  insert into feedbackgb.stock_snapshot_lines
    (snapshot_id, product_id, product_name, category_id, category_name, unit, quantity)
  select v_id,
         (elem->>'product_id')::int,
         coalesce(elem->>'product_name',''),
         elem->>'category_id',
         elem->>'category_name',
         elem->>'unit',
         coalesce((elem->>'quantity')::numeric, 0)
    from jsonb_array_elements(p_lines) as elem;

  return v_id;
end $$;

revoke all on function feedbackgb.replace_stock_snapshot(integer,integer,date,timestamptz,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function feedbackgb.replace_stock_snapshot(integer,integer,date,timestamptz,text,text,jsonb)
  to service_role;

do $$
declare v_table text;
begin
  foreach v_table in array array['stock_snapshots','stock_snapshot_lines'] loop
    execute format('alter table feedbackgb.%I enable row level security', v_table);
    execute format('revoke all on feedbackgb.%I from public, anon, authenticated', v_table);
    execute format('grant select, insert, update, delete on feedbackgb.%I to service_role', v_table);
  end loop;
end $$;

commit;
