-- Add-ons follow roster changes (6 Dec 2026).
-- When a shift is cleared, or its run changed, its add-ons aren't lost:
--   1. they move to the same driver's other shift that day that can take them (add-on's runs list), else
--   2. they're parked for that day and land on the next shift added (or switched) that day that can take them
--      (same driver first, then anyone).
-- Done / planned times travel with them. Past days are never touched. Key tasks (receiver / airport keys)
-- are left to sync_key_tasks. Every move is in the activity log (addon_moved / addon_parked).

create table if not exists addon_carry (
  id         bigserial primary key,
  day        date not null,
  driver     text,
  from_run   text,
  addon      text not null,
  done_at    jsonb,
  plan_at    jsonb,
  created_at timestamptz not null default now()
);
alter table addon_carry enable row level security;
drop policy if exists carry_read on addon_carry;
create policy carry_read on addon_carry for select to authenticated using (is_boss());

create or replace function public.nz_today() returns date language sql stable as
$$ select (now() at time zone 'Pacific/Auckland')::date $$;

create or replace function public.addon_fits(p_addon text, p_run text, p_day date) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_run, '') <> 'BU' and exists (
    select 1 from addons a where a.id = p_addon and p_run = any(a.runs)
      and not (a.no_saturday and extract(isodow from p_day) = 6))
$$;

create or replace function public.carry_addon(p_id uuid, p_day date, p_driver text, p_run text, p_addon text, p_done jsonb, p_plan jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare t uuid; t_run text;
begin
  if p_driver is not null then
    select s.id, s.run into t, t_run from shifts s
     where s.day = p_day and s.driver = p_driver and s.id <> p_id and addon_fits(p_addon, s.run, p_day)
     order by (p_addon = any(coalesce(s.addons, '{}'))) desc, (s.run ~ '^SUP'), s.start_at nulls last
     limit 1;
  end if;
  if t is not null then
    update shifts set
      addons = case when p_addon = any(coalesce(addons, '{}')) then addons else coalesce(addons, '{}') || p_addon end,
      done   = case when p_done is not null and not (coalesce(done, '{}'::jsonb) ? p_addon) then coalesce(done, '{}'::jsonb) || jsonb_build_object(p_addon, p_done) else done end,
      plan   = case when p_plan is not null and not (coalesce(plan, '{}'::jsonb) ? p_addon) then coalesce(plan, '{}'::jsonb) || jsonb_build_object(p_addon, p_plan) else plan end
    where id = t;
    perform log_event('addon_moved', p_day || ' ' || p_addon || ': ' || p_run || ' → ' || t_run || ' (' || p_driver || ')');
  else
    insert into addon_carry (day, driver, from_run, addon, done_at, plan_at) values (p_day, p_driver, p_run, p_addon, p_done, p_plan);
    perform log_event('addon_parked', p_day || ' ' || p_addon || ' from ' || p_run || ': waiting for a shift that day that can take it');
  end if;
end $$;

-- shift cleared: its add-ons go to another shift (or get parked)
create or replace function public.trg_addon_carry_del() returns trigger language plpgsql security definer set search_path = public as $$
declare a text;
begin
  if old.day < nz_today() then return old; end if;
  delete from addon_carry where day < nz_today();
  foreach a in array coalesce(old.addons, '{}') loop
    if a in ('tw_twrcvkey', 'tw_twairkeys') then continue; end if;
    perform carry_addon(old.id, old.day, old.driver, old.run, a, old.done -> a, old.plan -> a);
  end loop;
  return old;
end $$;

-- shift added, or its run switched: drop add-ons the new run can't take (they move on), pick up parked ones it can
create or replace function public.trg_addon_carry_iu() returns trigger language plpgsql security definer set search_path = public as $$
declare a text; keep text[] := '{}'; c record;
begin
  if new.day < nz_today() then return new; end if;
  if tg_op = 'INSERT' then
    -- an upsert onto an existing slot is an edit, not a new shift
    if exists (select 1 from shifts where day = new.day and run = new.run and slot = new.slot) then return new; end if;
  else
    if new.run is not distinct from old.run then return new; end if;
    foreach a in array coalesce(new.addons, '{}') loop
      if a in ('tw_twrcvkey', 'tw_twairkeys') or addon_fits(a, new.run, new.day) then keep := keep || a;
      else perform carry_addon(old.id, old.day, old.driver, old.run, a, old.done -> a, old.plan -> a); end if;
    end loop;
    new.addons := keep;
  end if;
  for c in select distinct on (addon) * from addon_carry
            where day = new.day and addon_fits(addon, new.run, new.day)
            order by addon, (driver is not distinct from new.driver) desc, created_at loop
    if not (c.addon = any(coalesce(new.addons, '{}'))) then new.addons := coalesce(new.addons, '{}') || c.addon; end if;
    if c.done_at is not null and not (coalesce(new.done, '{}'::jsonb) ? c.addon) then new.done := coalesce(new.done, '{}'::jsonb) || jsonb_build_object(c.addon, c.done_at); end if;
    if c.plan_at is not null and not (coalesce(new.plan, '{}'::jsonb) ? c.addon) then new.plan := coalesce(new.plan, '{}'::jsonb) || jsonb_build_object(c.addon, c.plan_at); end if;
    delete from addon_carry where day = new.day and addon = c.addon;
    perform log_event('addon_moved', new.day || ' ' || c.addon || ': ' || coalesce(c.from_run, '?') || ' → ' || new.run || ' (' || coalesce(new.driver, '-') || ')');
  end loop;
  return new;
end $$;

drop trigger if exists shifts_addon_carry_del on shifts;
create trigger shifts_addon_carry_del before delete on shifts for each row execute function trg_addon_carry_del();
drop trigger if exists shifts_addon_carry_iu on shifts;
create trigger shifts_addon_carry_iu before insert or update of run on shifts for each row execute function trg_addon_carry_iu();
