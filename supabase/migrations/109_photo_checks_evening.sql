-- AI photo checks + 6pm evening email to drivers (15 Dec 2026, live from Mon 21 Dec 2026). See functions/evening.
create table if not exists photo_checks (
  path       text primary key,
  day        date not null,
  shift_id   uuid,
  driver     text,
  task       text,
  ok         boolean,
  reason     text,
  model      text,
  checked_at timestamptz not null default now()
);
create index if not exists photo_checks_day on photo_checks (day);
alter table photo_checks enable row level security;
drop policy if exists pc_read on photo_checks;
create policy pc_read on photo_checks for select to authenticated using (is_boss() or driver = me());

-- farm papers still to do for a shift (service role / cron use)
create or replace function public.farm_left_count(p_shift uuid) returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from farm_drops d join farm_papers p on p.id = d.paper_id join shifts s on s.id = p_shift
   where d.status is null and p.active and d.week <= s.day
     and (p.run = s.run or not exists (select 1 from shifts o where o.day = s.day and o.run = case s.run when 'TUA' then 'FLY' else 'TUA' end and o.driver is not null))
$$;
revoke execute on function public.farm_left_count(uuid) from public, anon, authenticated;
grant execute on function public.farm_left_count(uuid) to service_role;

select cron.schedule('evening-check', '*/15 * * * *', $$ select net.http_post(url := 'https://vuqlrfyqbezwmftikxwt.supabase.co/functions/v1/evening', headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(select value from app_secrets where key='cron_secret')), body := '{}'::jsonb, timeout_milliseconds := 120000) $$);
