-- 100: GPS on every SOD and EOD (2 Dec 2026), checked against the depots.
-- The driver app sends the phone's position straight after the SOD / EOD goes in (kept in its own table so no SOD/EOD
-- triggers or edit requests fire). Older SODs/EODs, and any sent without a fix, fall back to the nearest saved GPS
-- trail point within 15 minutes. The owner portal's Routes tab lists the ones not at the TGE depot or an NZ Post depot.

create table if not exists public.depots (
  id        text primary key,
  name      text not null,
  lat       double precision not null,
  lng       double precision not null,
  radius_m  integer not null default 150
);
alter table public.depots enable row level security;
drop policy if exists read on public.depots;
create policy read on public.depots for select to authenticated using (true);
drop policy if exists boss on public.depots;
create policy boss on public.depots for all to authenticated using (is_boss()) with check (is_boss());

-- centres worked out from where drivers actually SOD/EOD (Nov 2026 GPS trails); 150 m circles
insert into public.depots (id, name, lat, lng, radius_m) values
  ('nzp_dud', 'NZ Post depot',          -45.88891, 170.50208, 150),
  ('tge_dud', 'TGE depot',              -45.88765, 170.50481, 250),
  ('nzp_law', 'NZ Post Lawrence',       -45.91314, 169.68737, 200)
on conflict (id) do nothing;

create table if not exists public.sod_eod_geo (
  shift_id  uuid not null,
  kind      text not null check (kind in ('sod', 'eod')),
  driver    text not null,
  at        timestamptz not null default now(),
  lat       double precision not null,
  lng       double precision not null,
  accuracy  real,
  primary key (shift_id, kind)
);
alter table public.sod_eod_geo enable row level security;
drop policy if exists require_2fa_staff on public.sod_eod_geo;
create policy require_2fa_staff on public.sod_eod_geo as restrictive for all to authenticated using (staff_ok()) with check (staff_ok());
drop policy if exists own_ins on public.sod_eod_geo;
create policy own_ins on public.sod_eod_geo for insert to authenticated with check (driver = me());
drop policy if exists read on public.sod_eod_geo;
create policy read on public.sod_eod_geo for select to authenticated using (driver = me() or is_boss());

create or replace function public.geo_m(a_lat double precision, a_lng double precision, b_lat double precision, b_lng double precision)
returns double precision language sql immutable as $$
  select 2 * 6371000 * asin(sqrt(power(sin(radians(b_lat - a_lat) / 2), 2) + cos(radians(a_lat)) * cos(radians(b_lat)) * power(sin(radians(b_lng - a_lng) / 2), 2)))
$$;

-- one row per SOD and EOD: where it was sent from, the nearest depot and whether it's at a depot
create or replace view public.sod_eod_where with (security_invoker = true) as
with x as (
  select 'sod'::text kind, s.shift_id, s.driver, s.sent_at, s.run_id from public.sod s
  union all
  select 'eod', e.shift_id, e.driver, e.sent_at, e.run_id from public.eod e
), p as (
  select x.*, sh.day, sh.run,
    coalesce(g.lat, t.lat) lat, coalesce(g.lng, t.lng) lng, coalesce(g.accuracy, t.accuracy) accuracy,
    case when g.lat is not null then 'phone' when t.lat is not null then 'trail' end src
  from x
  join public.shifts sh on sh.id = x.shift_id
  left join public.sod_eod_geo g on g.shift_id = x.shift_id and g.kind = x.kind
  left join lateral (
    select l.lat, l.lng, l.accuracy from public.locations l
    where g.lat is null and l.driver = x.driver and l.at between x.sent_at - interval '15 min' and x.sent_at + interval '15 min'
    order by (l.accuracy is null or l.accuracy > 150), abs(extract(epoch from l.at - x.sent_at)) limit 1
  ) t on true
)
select p.*, d.name depot, round(d.m)::int depot_m,
  case when p.lat is null then 'no_gps'
       when d.m <= d.radius_m + least(coalesce(p.accuracy, 0), 100) then 'depot'
       when p.accuracy > 150 then 'weak_gps'
       else 'away' end status
from p
left join lateral (
  select dp.name, dp.radius_m, public.geo_m(p.lat, p.lng, dp.lat, dp.lng) m from public.depots dp
  where p.lat is not null order by 3 limit 1
) d on true;

grant select on public.sod_eod_where to authenticated;
grant select on public.depots to authenticated;
grant select, insert on public.sod_eod_geo to authenticated;
