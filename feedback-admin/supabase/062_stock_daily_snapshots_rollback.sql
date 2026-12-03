-- Rollback for 062_stock_daily_snapshots.sql. Drops the daily 15:00 snapshots
-- (they are a 7-day cache of Poster data; nothing else depends on them).
begin;
drop table if exists feedbackgb.stock_daily_runs;
drop table if exists feedbackgb.stock_daily_snapshots;
commit;
