-- Read-only gate after installing 062_stock_daily_snapshots.sql.
-- Expected: both tables with RLS on, status check with 3 values, grants only for service_role.
select c.relname, c.relrowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'feedbackgb' and c.relname in ('stock_daily_snapshots', 'stock_daily_runs')
order by 1;

select pg_get_constraintdef(oid) as constraint_def
from pg_constraint
where conrelid = 'feedbackgb.stock_daily_snapshots'::regclass
order by conname;

select table_name, grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'feedbackgb' and table_name in ('stock_daily_snapshots', 'stock_daily_runs')
order by 1, 2, 3;

select snapshot_date, status, count(*) from feedbackgb.stock_daily_snapshots group by 1, 2 order by 1 desc, 2;
select * from feedbackgb.stock_daily_runs order by snapshot_date desc limit 7;
