-- Read-only gate after installing 061_bread_writeoffs.sql.
-- Expected: table with RLS on, 5 statuses in the check (incl. cancelled), private 2 MB bucket.
select c.relname, c.relrowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'feedbackgb' and c.relname = 'bread_writeoffs';

select pg_get_constraintdef(oid) as status_check
from pg_constraint
where conrelid = 'feedbackgb.bread_writeoffs'::regclass and conname like '%status%';

select indexname from pg_indexes
where schemaname = 'feedbackgb' and tablename = 'bread_writeoffs' order by indexname;

select grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'feedbackgb' and table_name = 'bread_writeoffs'
order by grantee, privilege_type;

select id, public, file_size_limit, allowed_mime_types
from storage.buckets where id = 'bread-writeoff-photos';

select status, dry_run, count(*) from feedbackgb.bread_writeoffs group by 1, 2 order by 1, 2;
