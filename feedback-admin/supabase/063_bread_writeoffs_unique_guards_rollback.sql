-- Rollback for 063_bread_writeoffs_unique_guards.sql (the app keeps its own checks).
drop index if exists feedbackgb.bread_writeoffs_one_open_per_store;
drop index if exists feedbackgb.bread_writeoffs_moving_unique;
