-- Two database guards for bread write-off acts (feedbackgb only, after 061).
-- The app checks both itself (route reads around every Poster write, open
-- acts before a new one); these indexes make the database refuse a race the
-- app cannot see (two requests at the same moment).
--
-- 1. One Poster moving = one act.
-- 2. One open act per store: a new act cannot start while another act of the
--    store is posting / uncertain / failed (it may still become a moving).
--
-- Safe on live data only if the readback's first two queries return no rows
-- (checked 2026-12-04: 1 act, posted).
create unique index if not exists bread_writeoffs_moving_unique
  on feedbackgb.bread_writeoffs (poster_moving_id)
  where poster_moving_id is not null;

create unique index if not exists bread_writeoffs_one_open_per_store
  on feedbackgb.bread_writeoffs (store_id)
  where status in ('posting', 'uncertain', 'failed');
