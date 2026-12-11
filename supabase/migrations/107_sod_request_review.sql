-- 107: Start-time sign-offs get a review step (12 Dec 2026). Admin (Alejandro/Stu) reviews first — can set the start time
-- and leave a note for Jeremy — then Jeremy approves/declines. Jeremy's card shows who reviewed it and when.
alter table public.sod_requests add column if not exists reviewed_by text references public.people(id);
alter table public.sod_requests add column if not exists reviewed_at timestamptz;
alter table public.sod_requests add column if not exists review_start time;   -- start time the reviewer thinks is right
alter table public.sod_requests add column if not exists review_note text;    -- reviewer's note to Jeremy

create or replace function public.sod_request_review(p_id uuid, p_started time default null, p_note text default null)
returns public.sod_requests language plpgsql security definer set search_path = public as $$
declare r public.sod_requests;
begin
  if coalesce(my_role()::text, '') not in ('owner','admin') then raise exception 'Only admin can review start times'; end if;
  update sod_requests set reviewed_by = me(), reviewed_at = now(), review_start = coalesce(p_started, started), review_note = nullif(trim(coalesce(p_note, '')), '')
    where id = p_id and status = 'pending' returning * into r;
  if r.id is null then raise exception 'Not waiting any more'; end if;
  return r;
end $$;
revoke all on function public.sod_request_review(uuid, time, text) from public, anon;
grant execute on function public.sod_request_review(uuid, time, text) to authenticated;
