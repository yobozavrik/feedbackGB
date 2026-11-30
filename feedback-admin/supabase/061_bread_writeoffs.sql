-- Bread write-off acts. On confirm the app creates a Poster moving from the
-- store storage to «Списання ХЛІБА» (storage 54); this table gives idempotency
-- (one act per client_submission_id) and an audit trail. Apply to feedbackgb only.
begin;

create table if not exists feedbackgb.bread_writeoffs (
  id uuid primary key default gen_random_uuid(),
  store_id integer not null references categories.spots(spot_id),
  from_storage_id integer,
  to_storage_id integer not null,
  created_by uuid not null references feedbackgb.users(id),
  source text not null check (source in ('home_store','replacement_permission','admin')),
  client_submission_id uuid not null unique,
  status text not null default 'posting' check (status in ('posting','posted','failed')),
  poster_moving_id bigint,
  lines jsonb not null,
  comment text,
  last_error text,
  created_at timestamptz not null default now(),
  posted_at timestamptz
);
create index if not exists bread_writeoffs_store_idx
  on feedbackgb.bread_writeoffs (store_id, created_at desc);
create index if not exists bread_writeoffs_author_idx
  on feedbackgb.bread_writeoffs (created_by, created_at desc);

alter table feedbackgb.bread_writeoffs enable row level security;
revoke all on feedbackgb.bread_writeoffs from public, anon, authenticated;
grant select, insert, update, delete on feedbackgb.bread_writeoffs to service_role;

commit;
