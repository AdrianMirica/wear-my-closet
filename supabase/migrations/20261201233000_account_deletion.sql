alter table app_private.account_security
  drop constraint recovery_operation_kind_valid;
alter table app_private.account_security
  add constraint recovery_operation_kind_valid check (
    (recovery_operation_id is null and recovery_operation_kind is null)
    or (recovery_operation_id is not null
      and recovery_operation_kind is not null
      and recovery_operation_kind in (
        'password_recovery', 'password_change', 'settings_password_change',
        'account_deletion'
      ))
  );

create function public.prepare_account_deletion(
  account_id uuid,
  session_id uuid,
  operation_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if account_id is null or session_id is null or operation_id is null then
    raise exception 'Invalid account deletion request' using errcode = '22023';
  end if;

  perform 1 from app_private.account_security as security
  where security.user_id = account_id
    and (
      (security.recovery_confirmed
        and not security.password_reset_required
        and not security.recovery_rotation_pending
        and security.recovery_operation_id is null)
      or security.recovery_operation_kind = 'account_deletion'
    )
  for update;
  if not found then
    raise exception 'Account deletion is unavailable' using errcode = '42501';
  end if;
  perform 1 from auth.sessions as session
  where session.id = session_id and session.user_id = account_id
  for key share;
  if not found then
    raise exception 'An active session is required' using errcode = '42501';
  end if;

  update app_private.account_security as security
  set recovery_operation_id = operation_id,
      recovery_started_at = clock_timestamp(),
      recovery_operation_kind = 'account_deletion'
  where security.user_id = account_id;
  delete from auth.sessions where user_id = account_id and id <> session_id;
end;
$$;
revoke all on function public.prepare_account_deletion(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.prepare_account_deletion(uuid, uuid, uuid)
  to service_role;

create function public.account_deletion_objects(account_id uuid, operation_id uuid)
returns table (bucket_id text, object_name text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from app_private.account_security as security
    where security.user_id = account_id
      and security.recovery_operation_id = operation_id
      and security.recovery_operation_kind = 'account_deletion'
  ) then
    raise exception 'Account deletion is unavailable' using errcode = '42501';
  end if;

  return query
  select object.bucket_id, object.name
  from storage.objects as object
  where object.owner_id = account_id::text or object.owner = account_id;
end;
$$;
revoke all on function public.account_deletion_objects(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.account_deletion_objects(uuid, uuid)
  to service_role;

create table app_private.completed_deletions (
  operation_hash bytea primary key,
  created_at timestamptz not null default clock_timestamp()
);
revoke all on app_private.completed_deletions from public, anon, authenticated;

create function public.mark_account_deletion_ready(account_id uuid, operation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from app_private.account_security as security
    where security.user_id = account_id
      and security.recovery_operation_id = operation_id
      and security.recovery_operation_kind = 'account_deletion'
  ) then
    raise exception 'Account deletion is unavailable' using errcode = '42501';
  end if;
  if exists (
    select 1 from storage.objects as object
    where object.owner_id = account_id::text or object.owner = account_id
  ) then
    raise exception 'Account objects remain' using errcode = '55000';
  end if;
  delete from app_private.completed_deletions
  where created_at < clock_timestamp() - interval '25 hours';
  insert into app_private.completed_deletions (operation_hash)
  values (extensions.digest(operation_id::text, 'sha256'))
  on conflict do nothing;
end;
$$;
revoke all on function public.mark_account_deletion_ready(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.mark_account_deletion_ready(uuid, uuid)
  to service_role;

create function public.account_deletion_was_ready(operation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from app_private.completed_deletions as deletion
    where deletion.operation_hash = extensions.digest(operation_id::text, 'sha256')
      and deletion.created_at >= clock_timestamp() - interval '25 hours'
  );
$$;
revoke all on function public.account_deletion_was_ready(uuid)
  from public, anon, authenticated;
grant execute on function public.account_deletion_was_ready(uuid)
  to service_role;

create or replace function public.get_account_access_state()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := app_private.require_recovery_setup_session();
  state text;
begin
  select case
    when security.recovery_operation_kind = 'account_deletion' then 'deletion_pending'
    when security.recovery_operation_id is not null then 'pending'
    when security.recovery_rotation_pending then 'rotation_required'
    when security.password_reset_required then 'change_required'
    when not security.recovery_confirmed then 'setup_required'
    else 'ready'
  end
  into state
  from app_private.account_security as security
  where security.user_id = v_user_id;

  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return coalesce(state, 'setup_required');
end;
$$;
