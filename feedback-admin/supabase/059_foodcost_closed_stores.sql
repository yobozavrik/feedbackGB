-- Foodcost-only current roster. Do not change categories.spots or delete history.
-- 2026-10-20 is the operational cutoff approved by the owner;
-- last Poster sales were 2026-10-19, with no sales 2026-10-20..2026-11-04.
begin;

create table feedbackgb.foodcost_store_closures (
  spot_id bigint primary key references categories.spots(spot_id),
  excluded_from date not null,
  reason text not null,
  recorded_at timestamptz not null default now()
);
alter table feedbackgb.foodcost_store_closures enable row level security;
revoke all on feedbackgb.foodcost_store_closures from public, anon, authenticated;
grant select on feedbackgb.foodcost_store_closures to service_role;
insert into feedbackgb.foodcost_store_closures(spot_id,excluded_from,reason)
values (24,'2026-10-20','Owner approved foodcost exclusion from 2026-10-20 based on no sales through 2026-11-04; last Poster sales 2026-10-19. Operational cutoff, not a confirmed closure date.');

create view feedbackgb.v_foodcost_stores with (security_barrier=true) as
select s.* from feedbackgb.v_stores s
where not exists (
  select 1 from feedbackgb.foodcost_store_closures c
  where c.spot_id=s.id and c.excluded_from <= (now() at time zone 'Europe/Kyiv')::date
);
revoke all on feedbackgb.v_foodcost_stores from public,anon,authenticated;
grant select on feedbackgb.v_foodcost_stores to service_role;
comment on view feedbackgb.v_foodcost_stores is
  'Current foodcost roster only. Historical runs/facts are retained; historical roster is not verified.';

-- Keep existing deployed leases, validation, ordering and ACLs; change only
-- the roster source in the two queue RPCs and two coverage views.
do $migration$
declare item record; definition text;
begin
  for item in
    select p.oid,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='feedbackgb' and p.proname in
      ('seed_foodcost_sales_backfill_jobs','claim_foodcost_sales_backfill_job')
  loop
    definition := pg_get_functiondef(item.oid);
    if position('feedbackgb.v_stores' in definition)=0 then
      raise exception 'Unexpected foodcost RPC definition: %',item.proname;
    end if;
    execute replace(definition,'feedbackgb.v_stores','feedbackgb.v_foodcost_stores');
  end loop;
  for item in
    select c.oid,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='feedbackgb' and c.relname in
      ('v_foodcost_sales_backfill_coverage','v_foodcost_sales_backfill_health')
    order by c.relname
  loop
    definition := pg_get_viewdef(item.oid,true);
    if position('feedbackgb.v_stores' in definition)=0 then
      raise exception 'Unexpected foodcost view definition: %',item.relname;
    end if;
    -- Replace the unqualified relation alias as well (v_stores.id).
    execute format('create or replace view feedbackgb.%I as %s',item.relname,
      replace(definition,'v_stores','v_foodcost_stores'));
  end loop;
end $migration$;
commit;
