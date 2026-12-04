-- One Poster moving = one bread write-off act. The app already refuses to
-- adopt a moving another act holds (route read before/after every POST); this
-- index makes the database refuse it too. Apply to feedbackgb only, after 061.
-- Safe on live data: before applying, the readback's first query must be empty
-- (checked 2026-12-04: no duplicates, 1 act).
create unique index if not exists bread_writeoffs_moving_unique
  on feedbackgb.bread_writeoffs (poster_moving_id)
  where poster_moving_id is not null;
