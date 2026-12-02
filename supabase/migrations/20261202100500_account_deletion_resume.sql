drop function public.prepare_account_deletion(uuid, uuid, uuid);

create function public.prepare_account_deletion(
  account_id uuid,
  session_id uuid,
  operation_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  active_operation_id uuid;
begin
  if account_id is null or session_id is null or operation_id is null then
    raise exception 'Invalid account deletion request' using errcode = '22023';
  end if;

  select security.recovery_operation_id into active_operation_id
  from app_private.account_security as security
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

  if active_operation_id is null then
    active_operation_id := operation_id;
    update app_private.account_security as security
    set recovery_operation_id = active_operation_id,
        recovery_started_at = clock_timestamp(),
        recovery_operation_kind = 'account_deletion'
    where security.user_id = account_id;
  end if;

  delete from auth.sessions where user_id = account_id and id <> session_id;
  return active_operation_id;
end;
$$;
revoke all on function public.prepare_account_deletion(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.prepare_account_deletion(uuid, uuid, uuid)
  to service_role;
