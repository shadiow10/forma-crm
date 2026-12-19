-- A copy of the school's data and the closing of a school are services of the Classtra team, not
-- buttons for the director (replaces the self-service of 0034).
--
-- * school_requests: the director asks ("data_copy" or "close_school"); the team sees the rows in
--   the dashboard, handles them and sets status to 'fait' (or 'annulé').
-- * Setting a close_school request to 'fait' schedules the deletion: read-only at once, erased
--   30 days later by purge-schools (0034), exactly as before.
-- * Only the team can schedule or cancel a deletion: both 0034 functions are taken away from the
--   app's users. The team cancels by clearing schools.delete_after in the dashboard.
create table school_requests (
  id bigint generated always as identity primary key,
  school_id bigint not null references schools(id) on delete cascade,
  kind text not null check (kind in ('data_copy', 'close_school')),
  status text not null default 'nouveau' check (status in ('nouveau', 'fait', 'annulé')),
  note text check (length(note) <= 500),
  requested_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index on school_requests (school_id);
alter table school_requests enable row level security;
create policy "director reads own requests" on school_requests for select to authenticated
  using (private.has_role(school_id, '{director}'));
create policy "director asks" on school_requests for insert to authenticated
  with check (private.has_role(school_id, '{director}') and status = 'nouveau');
revoke all on school_requests from anon, authenticated;
grant select on school_requests to authenticated;
grant insert (school_id, kind, note) on school_requests to authenticated;

create function private.handle_school_request()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.done_at := case when new.status = 'nouveau' then null else coalesce(new.done_at, now()) end;
  if new.kind = 'close_school' and new.status = 'fait' and old.status is distinct from 'fait' then
    update public.schools set delete_after = private.today() + 30, delete_requested_by = new.requested_by
      where id = new.school_id and not is_demo and delete_after is null;
  end if;
  return new;
end $$;
create trigger handle_school_request before update of status on school_requests
  for each row execute function private.handle_school_request();

revoke execute on function public.request_school_deletion(bigint, text) from authenticated;
revoke execute on function public.cancel_school_deletion(bigint) from authenticated;
