-- Farm papers (15 Dec 2026).
-- Farm papers go out on Mondays on TUA and the Flyer. Each farm paper address pops up on the driver's portal and needs a
-- photo of the paper in the letterbox to tick it off. Anything not photographed carries over to the next TUA / Flyer run
-- and stays there until it's done. Flyer papers show on TUA on days with no Flyer shift (Tue / Thu), and the other way round.
-- A driver can mark "No paper" for an address (with a note) when there was no paper for it; that goes to the owner portal.
-- The list was built from the TUA and Flyer M/W/F run sheets (numbers on the right) and checked against the D5636 farm papers
-- list; rows with check_note didn't match between the two and should be confirmed (No paper sorts out any that are wrong).

create table if not exists farm_papers (
  id         serial primary key,
  run        text not null,              -- TUA or FLY
  stage      int,
  seq        int not null default 0,     -- order on the run
  number     text not null,
  street     text not null,
  size       text,                       -- Small / Large / Cluster
  check_note text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists farm_drops (
  id        bigserial primary key,
  paper_id  int not null references farm_papers(id) on delete cascade,
  week      date not null,               -- the Monday the paper went out
  status    text,                        -- null = to do, 'done' (photo), 'nopaper'
  done_at   timestamptz,
  shift_id  uuid,
  run       text,
  driver    text,
  photo     text,
  note      text,
  carried   int not null default 0,      -- how many EODs it was carried over from
  unique (paper_id, week)
);
create index if not exists farm_drops_open on farm_drops (week) where status is null;
alter table farm_papers enable row level security;
alter table farm_drops enable row level security;
drop policy if exists fp_read on farm_papers; create policy fp_read on farm_papers for select to authenticated using (true);
drop policy if exists fp_boss on farm_papers; create policy fp_boss on farm_papers for all to authenticated using (is_boss()) with check (is_boss());
drop policy if exists fd_read on farm_drops; create policy fd_read on farm_drops for select to authenticated using (true);
drop policy if exists fd_boss on farm_drops; create policy fd_boss on farm_drops for all to authenticated using (is_boss()) with check (is_boss());

-- first Monday the system issues papers for
create or replace function public.farm_start() returns date language sql immutable as $$ select date '2026-12-21' $$;

-- a shift's farm papers: still to do (this week's and carried over) plus the ones done on this shift
create or replace function public.farm_due(p_shift uuid) returns table (
  drop_id bigint, paper_id int, week date, run text, stage int, seq int, number text, street text, size text, status text, done_at timestamptz, photo text, carried int, mine boolean)
language plpgsql security definer set search_path = public as $$
declare s shifts; wk date; other text;
begin
  select * into s from shifts where id = p_shift;
  if s.id is null or s.run not in ('TUA', 'FLY') then return; end if;
  if not (s.driver = me() or s.trainee = me() or is_boss() or has_perm('roster')) then raise exception 'not your shift'; end if;
  wk := s.day - (extract(isodow from s.day)::int - 1);
  if s.day <= nz_today() and wk >= farm_start() then
    insert into farm_drops (paper_id, week) select id, wk from farm_papers where active on conflict do nothing;
  end if;
  other := case s.run when 'TUA' then 'FLY' else 'TUA' end;
  return query
    select d.id, p.id, d.week, p.run, p.stage, p.seq, p.number, p.street, p.size, d.status, d.done_at, d.photo, d.carried, (d.shift_id = s.id)
    from farm_drops d join farm_papers p on p.id = d.paper_id
    where d.week <= s.day and (
      (d.status is null and p.active and (p.run = s.run or not exists (
         select 1 from shifts o where o.day = s.day and o.run = other and o.driver is not null)))
      or d.shift_id = s.id)
    order by (d.status is null) desc, (p.run <> s.run), p.stage nulls last, p.seq, d.week;
end $$;
grant execute on function public.farm_due(uuid) to authenticated;

-- photo taken (p_status 'done') or no paper for this address ('nopaper', with a note)
create or replace function public.farm_drop_done(p_drop bigint, p_shift uuid, p_path text, p_status text default 'done', p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare s shifts;
begin
  select * into s from shifts where id = p_shift;
  if s.id is null or not (s.driver = me() or s.trainee = me() or is_boss() or has_perm('roster')) then raise exception 'not your shift'; end if;
  if p_status not in ('done', 'nopaper') then raise exception 'bad status'; end if;
  if p_status = 'done' and coalesce(p_path, '') = '' then raise exception 'take the photo first'; end if;
  if p_status = 'nopaper' and coalesce(trim(p_note), '') = '' then raise exception 'add a note'; end if;
  update farm_drops set status = p_status, done_at = now(), shift_id = s.id, run = s.run, driver = s.driver, photo = p_path, note = nullif(trim(p_note), '')
   where id = p_drop and status is null;
end $$;
grant execute on function public.farm_drop_done(bigint, uuid, text, text, text) to authenticated;

-- owner: put a drop back to "to do" (e.g. a bad photo)
create or replace function public.farm_drop_reopen(p_drop bigint) returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_boss() then raise exception 'owner only'; end if;
  update farm_drops set status = null, done_at = null, shift_id = null, run = null, driver = null, photo = null, note = null where id = p_drop;
end $$;
grant execute on function public.farm_drop_reopen(bigint) to authenticated;

-- EOD with farm papers left: they carry over to the next TUA / Flyer run (counted and logged)
create or replace function public.farm_carry(p_shift uuid) returns int language plpgsql security definer set search_path = public as $$
declare s shifts; n int;
begin
  select * into s from shifts where id = p_shift;
  if s.id is null or not (s.driver = me() or s.trainee = me() or is_boss() or has_perm('roster')) then raise exception 'not your shift'; end if;
  update farm_drops set carried = carried + 1 where id in (select f.drop_id from farm_due(p_shift) f where f.status is null);
  get diagnostics n = row_count;
  if n > 0 then perform log_event('farm_carry', s.day || ' ' || s.run || ': ' || n || ' farm papers carried over (' || coalesce(s.driver, '-') || ')'); end if;
  return n;
end $$;
grant execute on function public.farm_carry(uuid) to authenticated;

-- the address list (from the run sheets, checked against the farm papers list)
insert into farm_papers (run, stage, seq, number, street, size, check_note)
select v.run, v.stage, v.seq, v.number, v.street, v.size, v.chk from (values
  ('TUA',1,10,'61','Allanton Rd','Small',null),
  ('TUA',1,20,'100','Allanton Rd','Large',null),
  ('TUA',1,30,'234','Allanton Rd','Large',null),
  ('TUA',1,40,'244','Allanton Rd','Large',null),
  ('TUA',1,50,'319 & 320','Allanton Rd','Small',null),
  ('TUA',1,60,'333','Allanton Rd','Large',null),
  ('TUA',1,70,'102','Granton Rd','Small',null),
  ('TUA',1,80,'430','Allanton Rd','Large',null),
  ('TUA',1,90,'53','Huntly Rd','Large',null),
  ('TUA',1,100,'60 & 63','Huntly Rd','Large',null),
  ('TUA',1,110,'95','Huntly Rd','Large',null),
  ('TUA',1,120,'102','Huntly Rd','Small',null),
  ('TUA',1,130,'106','Huntly Rd','Large',null),
  ('TUA',1,140,'200','Huntly Rd','Large',null),
  ('TUA',1,150,'241','Huntly Rd','Large',null),
  ('TUA',2,10,'76','Church Rd East',null,'Run sheet says 76, farm papers list says 74'),
  ('TUA',2,20,'74','Church Rd East','Small','Farm papers list says 74, run sheet says 76'),
  ('TUA',2,30,'82','Church Rd East','Small',null),
  ('TUA',2,40,'95','Church Rd East','Large',null),
  ('TUA',2,50,'30','Church Rd West','Large',null),
  ('TUA',2,60,'42','Woodside Rd','Large',null),
  ('TUA',2,70,'52','Woodside Rd','Small',null),
  ('TUA',2,80,'75','Woodside Rd','Large',null),
  ('TUA',2,90,'74','Woodside Rd','Large',null),
  ('TUA',2,100,'98','Woodside Rd','Small',null),
  ('TUA',2,110,'22','Berwick Rd (Woodside cluster)','Large',null),
  ('TUA',2,120,'26','Berwick Rd (Woodside cluster)',null,'On the run sheet only, not the farm papers list'),
  ('TUA',2,130,'187','McDonald Rd','Large',null),
  ('TUA',2,140,'167','McDonald Rd','Large',null),
  ('TUA',2,150,'94','Mann Rd','Large',null),
  ('TUA',2,160,'91','Mann Rd','Large',null),
  ('TUA',2,170,'70','Mann Rd','Large',null),
  ('TUA',2,180,'46','Mann Rd','Large',null),
  ('TUA',2,190,'31/2','Mann Rd','Large',null),
  ('TUA',2,200,'56 & 53','McPherson Rd','Large/Small','On the farm papers list only (run sheet has "MacDonald 56")'),
  ('TUA',3,10,'427','Huntly Rd','Large',null),
  ('TUA',3,20,'35','Maungatua Rd','Large',null),
  ('TUA',3,30,'43','Tree Rd (cluster)','Small',null),
  ('TUA',3,40,'43','Currie Rd (cluster)',null,'On the run sheet only, not the farm papers list'),
  ('TUA',3,50,'434, 395 & 397','Miller Rd (cluster)','Cluster',null),
  ('TUA',3,60,'171','Lee Canal Rd',null,null),
  ('TUA',3,70,'356','Otokia Rd West',null,null),
  ('TUA',4,10,'187','Maungatua Rd','Large',null),
  ('TUA',4,20,'244 & 369','Maungatua Rd','Large',null),
  ('TUA',4,30,'387','Maungatua Rd','Large',null),
  ('TUA',4,40,'474 & 487','Maungatua Rd','Large',null),
  ('TUA',4,50,'495','Maungatua Rd','Large',null),
  ('TUA',4,60,'80','McLaren Rd','Large',null),
  ('TUA',4,70,'74','Heenan Rd (cluster)','Large',null),
  ('TUA',4,80,'105','Heenan Rd','Small',null),
  ('TUA',4,90,'149','Munro Rd','Large',null),
  ('TUA',5,10,'792, 795 & 796','Maungatua Rd (cluster)','Cluster',null),
  ('TUA',5,20,'330','Marshall Rd West','Large',null),
  ('TUA',5,30,'285A & 288','Marshall Rd West',null,null),
  ('TUA',5,40,'193/111','Marshall Rd West','Large','On the farm papers list only'),
  ('TUA',6,10,'257','Kirks Drain Rd',null,'Run sheet says 257, farm papers list says 179'),
  ('TUA',6,20,'179','Kirks Drain Rd',null,'Farm papers list says 179, run sheet says 257'),
  ('TUA',6,30,'142','Miller Rd','Large',null),
  ('TUA',8,10,'196','Bremners Rd','Large',null),
  ('TUA',8,20,'456','Granton Rd','Large','Run sheet says 456, farm papers list says 457'),
  ('TUA',8,30,'290','Granton Rd','Large',null),
  ('TUA',8,40,'153','Dow Rd',null,'Run sheet says 153, farm papers list says 72'),
  ('TUA',8,50,'72','Dow Rd',null,'Farm papers list says 72, run sheet says 153'),
  ('TUA',8,60,'299 & 295','Nichols Rd','Large',null),
  ('TUA',8,70,'47','Wilson Rd','Large','On the farm papers list only: not on either run sheet, confirm the run'),
  ('TUA',8,80,'3','Farm Rd West',null,'On the farm papers list only: not on either run sheet, confirm the run'),
  ('FLY',1,10,'109','Henley-Berwick Rd','Small',null),
  ('FLY',1,20,'138','Henley-Berwick Rd (Bull Creek)',null,null),
  ('FLY',1,30,'159','Henley-Berwick Rd','Large',null),
  ('FLY',1,40,'206','Henley-Berwick Rd',null,null),
  ('FLY',1,50,'392','Bull Creek Rd',null,null),
  ('FLY',1,60,'76','Waipori Falls Rd','Small',null),
  ('FLY',1,70,'82','Waipori Falls Rd','Large',null),
  ('FLY',1,80,'115 & 122','Waipori Falls Rd','Large',null),
  ('FLY',1,90,'29','Shaw Rd (cluster)','Large',null),
  ('FLY',1,100,'90 & 97','Shaw Rd (cluster)','Large',null),
  ('FLY',2,10,'663 & 665','Berwick Rd','Large',null),
  ('FLY',2,20,'693','Berwick Rd',null,'On the run sheet only, not the farm papers list'),
  ('FLY',2,30,'1388','Berwick Rd','Large',null),
  ('FLY',2,40,'1453','Berwick Rd','Large',null),
  ('FLY',2,50,'178','Baker Rd (cluster 174-268)','Cluster',null),
  ('FLY',2,60,'66, 154 & 162','Waihola Hill Rd (cluster)','Cluster','On the farm papers list only, not the run sheet'),
  ('FLY',2,70,'10 & 162','Cullen Rd','Large',null),
  ('FLY',2,80,'82','Berriedale Rd','Large',null),
  ('FLY',2,90,'68 & 77','Driver Rd','Small',null),
  ('FLY',2,100,'49','Phosphate Rd','Large',null),
  ('FLY',3,10,'841-852','Waihola Highway',null,null),
  ('FLY',3,20,'959-961','Waihola Highway','Large',null),
  ('FLY',3,30,'9','Surrey Bay Rd',null,null),
  ('FLY',3,40,'990-992','Waihola Highway','Large',null),
  ('FLY',3,50,'67 & 2','Surrey Hgt',null,null),
  ('FLY',3,60,'64 & 1060','Surrey Hgt',null,null),
  ('FLY',4,10,'20','Titri Rd',null,null),
  ('FLY',4,20,'280','Titri Rd',null,null),
  ('FLY',5,10,'42','Taieri Ferry Rd',null,null),
  ('FLY',5,20,'224','Taieri Ferry Rd',null,null),
  ('FLY',6,10,'1228','Centre Rd','Large',null),
  ('FLY',6,20,'60','Marshall Rd West','Large',null),
  ('FLY',6,30,'938','Centre Rd',null,null),
  ('FLY',6,40,'55','Otokia Rd East','Small/Large',null),
  ('FLY',6,50,'825','Centre Rd',null,null),
  ('FLY',6,60,'700','Centre Rd',null,null),
  ('FLY',6,70,'651 & 529','Centre Rd',null,null),
  ('FLY',8,10,'6','Nichols Rd',null,null),
  ('FLY',8,20,'22 & 52','Bruce Rd',null,null),
  ('FLY',8,30,'456 & 458','Centre Rd','Small',null),
  ('FLY',8,40,'417','Centre Rd',null,null),
  ('FLY',8,50,'217','Centre Rd',null,null)
) as v(run, stage, seq, number, street, size, chk)
where not exists (select 1 from farm_papers);

alter publication supabase_realtime add table farm_drops;
