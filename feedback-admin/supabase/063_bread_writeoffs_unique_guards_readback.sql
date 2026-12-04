-- Read-only gate for 063_bread_writeoffs_unique_guards.sql.
-- Before applying: queries 1 and 2 must return no rows.
-- After applying: query 3 lists both indexes as CREATE UNIQUE INDEX ... WHERE ...
select poster_moving_id, count(*), array_agg(act_code)
from feedbackgb.bread_writeoffs
where poster_moving_id is not null
group by 1 having count(*) > 1;

select store_id, count(*), array_agg(act_code || ':' || status)
from feedbackgb.bread_writeoffs
where status in ('posting', 'uncertain', 'failed')
group by 1 having count(*) > 1;

select indexname, indexdef from pg_indexes
where schemaname = 'feedbackgb' and tablename = 'bread_writeoffs'
  and indexname in ('bread_writeoffs_moving_unique', 'bread_writeoffs_one_open_per_store')
order by 1;
