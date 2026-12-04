-- Read-only gate for 063_bread_writeoffs_moving_unique.sql.
-- Before applying: the first query must return no rows (no moving held twice).
-- After applying: the index is listed as UNIQUE ... WHERE poster_moving_id IS NOT NULL.
select poster_moving_id, count(*), array_agg(act_code)
from feedbackgb.bread_writeoffs
where poster_moving_id is not null
group by 1 having count(*) > 1;

select indexname, indexdef from pg_indexes
where schemaname = 'feedbackgb' and tablename = 'bread_writeoffs' and indexname = 'bread_writeoffs_moving_unique';
