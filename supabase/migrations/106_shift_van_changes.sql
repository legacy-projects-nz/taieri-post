-- Up to two vehicle changes part-way through a shift: [{"van":"ABC123","at":"10:30"}, …]. shifts.van stays the vehicle they start in.
alter table public.shifts add column if not exists van_changes jsonb not null default '[]'::jsonb;
alter table public.shifts add constraint shifts_van_changes_chk check (jsonb_typeof(van_changes) = 'array' and jsonb_array_length(van_changes) <= 2);

create or replace function public._shift_snap(s shifts) returns jsonb language sql immutable as $function$
  select jsonb_build_object('driver', s.driver, 'van', s.van, 'van_changes', s.van_changes,
    'start_at', to_char(s.start_at, 'HH24:MI'), 'end_at', to_char(s.end_at, 'HH24:MI'),
    'addons', coalesce((select jsonb_agg(a order by a) from unnest(s.addons) a), '[]'::jsonb), 'trainee', s.trainee)
$function$;
