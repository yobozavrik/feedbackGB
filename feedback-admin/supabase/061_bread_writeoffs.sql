-- Bread write-off acts with a mandatory photo (plan §13).
-- On confirm the app stores the photo, then creates a Poster moving from the
-- store storage to «Списання ХЛІБА» (storage 54). This table gives idempotency
-- (one act per client_submission_id), the audit trail and the state needed to
-- retry safely without a double moving. Apply to feedbackgb only.
--
-- status:
--   posting   — claimed by a request that is talking to Poster right now
--   posted    — Poster moving created (or found) / dry run finished
--   failed    — Poster rejected the moving or the photo upload failed; nothing
--               was created in Poster, a plain retry is safe
--   uncertain — timeout / network / 5xx: the moving MAY exist; a retry first
--               looks it up (moving_date + storages + lines) before creating
--   cancelled — a `failed` act the author (or an admin) dropped: nothing exists
--               in Poster, the act can no longer be retried. Only `failed` may
--               be cancelled — an `uncertain` moving might exist in Poster.
begin;

create table if not exists feedbackgb.bread_writeoffs (
  id uuid primary key,
  act_code text not null,
  store_id integer not null references categories.spots(spot_id),
  from_storage_id integer not null,
  to_storage_id integer not null,
  created_by uuid not null references feedbackgb.users(id),
  source text not null check (source in ('home_store','replacement_permission','admin')),
  client_submission_id uuid not null unique,
  status text not null default 'posting'
    check (status in ('posting','posted','failed','uncertain','cancelled')),
  dry_run boolean not null default false,
  -- Poster-local time sent as moving[date] ("YYYY-MM-DD HH:MM:00"); reused on
  -- retry so an uncertain moving can be matched in storage.getMoves.
  moving_date text not null,
  poster_moving_id bigint,
  -- [{product_id, ingredient_id, name, unit, num, left_before, over_stock}]
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) > 0),
  total_qty integer not null check (total_qty > 0),
  over_stock_count integer not null default 0,
  photo_path text not null,
  photo_mime text not null check (photo_mime in ('image/jpeg','image/png','image/webp')),
  photo_deleted_at timestamptz,
  tg_message_id bigint,
  tg_notified_at timestamptz,
  tg_attempts integer not null default 0,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  posted_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid references feedbackgb.users(id),
  check ((status = 'cancelled') = (cancelled_at is not null))
);

create index if not exists bread_writeoffs_store_idx
  on feedbackgb.bread_writeoffs (store_id, created_at desc);
create index if not exists bread_writeoffs_author_idx
  on feedbackgb.bread_writeoffs (created_by, created_at desc);
create index if not exists bread_writeoffs_created_idx
  on feedbackgb.bread_writeoffs (created_at desc);
create index if not exists bread_writeoffs_open_idx
  on feedbackgb.bread_writeoffs (status, updated_at)
  where status in ('posting','uncertain');

alter table feedbackgb.bread_writeoffs enable row level security;
revoke all on feedbackgb.bread_writeoffs from public, anon, authenticated;
grant select, insert, update, delete on feedbackgb.bread_writeoffs to service_role;

-- Private photo bucket: 2 MB, images only. Photos are kept 90 days
-- (bread-writeoff-maintenance cron), the act row stays forever.
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('bread-writeoff-photos', 'bread-writeoff-photos', false, 2097152,
  array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

commit;
