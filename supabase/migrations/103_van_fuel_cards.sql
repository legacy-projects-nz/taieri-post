-- Fuel card (last four digits) per van. Kept out of the vans table because every driver can read vans;
-- this table is owner / admin / fleet only (drivers can't see it).
create table if not exists van_fuel_cards (
  plate      text primary key references vans(plate) on update cascade on delete cascade,
  last4      text not null check (last4 ~ '^[0-9]{4}$'),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table van_fuel_cards enable row level security;
drop policy if exists fuel_admin on van_fuel_cards;
create policy fuel_admin on van_fuel_cards for all to authenticated
  using (is_boss() or my_role() = 'fleet') with check (is_boss() or my_role() = 'fleet');
