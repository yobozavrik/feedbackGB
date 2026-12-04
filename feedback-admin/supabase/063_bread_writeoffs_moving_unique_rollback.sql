-- Rollback for 063_bread_writeoffs_moving_unique.sql (the app keeps its own check).
drop index if exists feedbackgb.bread_writeoffs_moving_unique;
