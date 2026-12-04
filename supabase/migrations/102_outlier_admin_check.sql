-- 102: Admin check when an EOD figure is more than 30% away from that run's norm (5 Dec 2026).
-- Norm = median of the same run's last 20 EODs (other shifts), needs 5+ past values.
-- A record with eod.extra.exclude_norm = true is never checked and never counted in a norm.
-- Small numbers are noisy, so the gap must also be at least 3 (10 for km). Fixed on edit → the alert resolves itself.
create or replace function public.eod_outlier_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_run text; v_day date; v_nm text; f text; lab text; v numeric; med numeric; n int; gap numeric; k text;
  v_km numeric; v_startkm numeric;
  fields text[] := array['stops','parcels','pickups','pickup_stops','pickup_parcels','mail_stops','trays','sort_min','km'];
  labels text[] := array['stops','parcels','pick-ups','pick-up stops','pick-up parcels','mail stops','trays','sort minutes','km driven'];
begin
  if coalesce((new.extra->>'exclude_norm')::boolean, false) then return new; end if;   -- flagged record: left out of the norms
  select s.run, s.day into v_run, v_day from shifts s where s.id = new.shift_id;
  if v_run is null then return new; end if;
  select split_part(name, ' ', 1) into v_nm from people where id = new.driver;
  select start_km into v_startkm from sod where shift_id = new.shift_id;
  v_km := case when new.end_km is not null and v_startkm is not null and new.end_km >= v_startkm then new.end_km - v_startkm end;
  for i in 1 .. array_length(fields, 1) loop
    f := fields[i]; lab := labels[i]; k := 'outlier|' || new.shift_id || '|' || f;
    v := case f when 'km' then v_km else (to_jsonb(new) ->> f)::numeric end;
    if v is null then
      update alerts set resolved_at = now(), resolved_by = 'system' where dedupe_key = k and resolved_at is null;
      continue;
    end if;
    select percentile_cont(0.5) within group (order by x), count(*) into med, n from (
      select x from (
        select s.day d, case f when 'km' then (e.end_km - so.start_km)::numeric else (to_jsonb(e) ->> f)::numeric end x
        from eod e join shifts s on s.id = e.shift_id left join sod so on so.shift_id = e.shift_id
        where s.run = v_run and e.shift_id <> new.shift_id and s.day <= v_day
          and not coalesce((e.extra->>'exclude_norm')::boolean, false)) a
      where x is not null and x >= 0 order by d desc limit 20) h;
    gap := abs(v - med);
    if n >= 5 and med > 0 and gap / med > 0.30 and gap >= (case f when 'km' then 10 else 3 end) then
      insert into alerts (kind, driver, shift_id, title, body, dedupe_key)
      values ('other', new.driver, new.shift_id,
        'Admin check: ' || coalesce(v_nm, new.driver) || ' ' || v_run || ' ' || lab || ' ' || rtrim(to_char(v, 'FM999990.##'), '.'),
        to_char(v_day, 'Dy DD Mon') || ' · normal is about ' || rtrim(to_char(med, 'FM999990.#'), '.') || ' (' || (case when v > med then '+' else '−' end) || round(gap / med * 100) || '%). Check the entry is right.',
        k)
      on conflict (dedupe_key) do update set title = excluded.title, body = excluded.body, resolved_at = null, resolved_by = null, created_at = now()
        where alerts.title is distinct from excluded.title;   -- a re-save with the same figure doesn't reopen a checked alert
    else
      update alerts set resolved_at = now(), resolved_by = 'system' where dedupe_key = k and resolved_at is null;
    end if;
  end loop;
  return new;
exception when others then
  return new;   -- never block an EOD
end $$;

create or replace trigger eod_outlier_check after insert or update on public.eod for each row execute function public.eod_outlier_check();
