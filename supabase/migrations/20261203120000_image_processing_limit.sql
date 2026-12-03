create table public.image_processing_requests (
  owner_id uuid not null references auth.users (id) on delete cascade,
  window_start timestamptz not null,
  request_count smallint not null check (request_count between 1 and 10),
  primary key (owner_id, window_start)
);

alter table public.image_processing_requests enable row level security;
revoke all on table public.image_processing_requests from public, anon, authenticated;

create function public.consume_image_processing_quota()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  account_id uuid := (select auth.uid());
  current_window timestamptz := date_trunc('minute', statement_timestamp());
  updated_count smallint;
begin
  if account_id is null then
    return false;
  end if;
  if not (select public.can_access_private_data()) then
    raise exception 'Account cannot process images' using errcode = '42501';
  end if;

  delete from public.image_processing_requests
  where owner_id = account_id
    and window_start < current_window - interval '1 hour';

  insert into public.image_processing_requests as stored (
    owner_id,
    window_start,
    request_count
  )
  values (account_id, current_window, 1)
  on conflict (owner_id, window_start)
  do update set request_count = stored.request_count + 1
  where stored.request_count < 10
  returning request_count into updated_count;

  return updated_count is not null;
end;
$$;

revoke all on function public.consume_image_processing_quota() from public, anon;
grant execute on function public.consume_image_processing_quota() to authenticated;
