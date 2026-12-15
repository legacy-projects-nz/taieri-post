-- Farm paper time (15 Dec 2026): from Mon 21 Dec the Newspapers allowance on Tour / Flyer is earned per paper photographed,
-- on the shift that actually photographed it (so papers carried over credit whoever is on the next run, not the driver who left them).
-- Each paper is worth the run's full allowance (45 min) ÷ the number of active papers on its run, so a full run still earns 45 min.
-- Photos the AI check fails don't count. shifts.farm_min holds the minutes; the scoring engine uses it instead of the EOD tick.
alter table shifts add column if not exists farm_min numeric;

create or replace function public.farm_recalc(p_shift uuid) returns void language sql security definer set search_path = public as $$
  update shifts set farm_min = coalesce((
    select round(sum(45.0 / nullif((select count(*) from farm_papers q where q.run = p.run and q.active), 0)), 1)
      from farm_drops d join farm_papers p on p.id = d.paper_id
     where d.shift_id = p_shift and d.status = 'done'
       and not exists (select 1 from photo_checks c where c.path = d.photo and c.ok = false)), 0)
  where id = p_shift
$$;

create or replace function public.trg_farm_drops_min() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.shift_id is not null and old.shift_id is distinct from new.shift_id then perform farm_recalc(old.shift_id); end if;
  if new.shift_id is not null then perform farm_recalc(new.shift_id); end if;
  return new;
end $$;
drop trigger if exists farm_drops_min on farm_drops;
create trigger farm_drops_min after insert or update on farm_drops for each row execute function trg_farm_drops_min();

create or replace function public.trg_photo_checks_farm() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.task = 'farm' and new.shift_id is not null then perform farm_recalc(new.shift_id); end if;
  return new;
end $$;
drop trigger if exists photo_checks_farm on photo_checks;
create trigger photo_checks_farm after insert or update on photo_checks for each row execute function trg_photo_checks_farm();

-- carried-over farm papers for a shift (from an earlier week, or carried at an EOD) → one alert to that run's driver (tick)
create or replace function public.farm_carried_count(p_shift uuid) returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from farm_drops d join farm_papers p on p.id = d.paper_id join shifts s on s.id = p_shift
   where d.status is null and p.active and d.week <= s.day and (d.carried > 0 or d.week < s.day - (extract(isodow from s.day)::int - 1))
     and (p.run = s.run or not exists (select 1 from shifts o where o.day = s.day and o.run = case s.run when 'TUA' then 'FLY' else 'TUA' end and o.driver is not null))
$$;
revoke execute on function public.farm_carried_count(uuid) from public, anon, authenticated;
grant execute on function public.farm_carried_count(uuid) to service_role;
