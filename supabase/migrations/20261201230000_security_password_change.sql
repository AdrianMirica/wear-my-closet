alter table app_private.account_security
  drop constraint recovery_operation_kind_valid;
alter table app_private.account_security
  add constraint recovery_operation_kind_valid check (
    (recovery_operation_id is null and recovery_operation_kind is null)
    or (recovery_operation_id is not null
      and recovery_operation_kind is not null
      and recovery_operation_kind in (
        'password_recovery', 'password_change', 'settings_password_change'
      ))
  );

create function public.reserve_settings_password_change(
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
    raise exception 'Invalid password change reservation' using errcode = '22023';
  end if;

  perform 1 from app_private.account_security as security
  where security.user_id = account_id
    and security.recovery_confirmed
    and not security.password_reset_required
    and not security.recovery_rotation_pending
    and security.recovery_operation_id is null
  for update;
  if not found then
    raise exception 'Password change is unavailable' using errcode = '42501';
  end if;

  perform 1 from auth.sessions as session
  where session.id = session_id and session.user_id = account_id
  for key share;
  if not found then
    raise exception 'An active session is required' using errcode = '42501';
  end if;

  update app_private.account_security as security
  set password_reset_required = true,
      recovery_operation_id = operation_id,
      recovery_started_at = clock_timestamp(),
      recovery_operation_kind = 'settings_password_change'
  where security.user_id = account_id;
end;
$$;
revoke all on function public.reserve_settings_password_change(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_settings_password_change(uuid, uuid, uuid)
  to service_role;

create function public.cancel_settings_password_change(account_id uuid, operation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update app_private.account_security as security
  set password_reset_required = false,
      recovery_operation_id = null,
      recovery_started_at = null,
      recovery_operation_kind = null
  where security.user_id = account_id
    and security.recovery_operation_id = operation_id
    and security.recovery_operation_kind = 'settings_password_change'
    and security.password_reset_required;

  if not found then
    raise exception 'Password change operation does not match' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.cancel_settings_password_change(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.cancel_settings_password_change(uuid, uuid)
  to service_role;

create or replace function public.finish_required_password_change(account_id uuid, operation_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  code text := encode(extensions.gen_random_bytes(16), 'hex');
begin
  update app_private.account_security as security
  set recovery_code_hash = extensions.digest(code, 'sha256'),
      recovery_confirmed = false,
      recovery_rotation_pending = true,
      recovery_operation_id = null,
      recovery_started_at = null,
      recovery_operation_kind = null
  where security.user_id = account_id
    and security.recovery_operation_id = operation_id
    and security.recovery_operation_kind in ('password_change', 'settings_password_change')
    and security.password_reset_required;

  if not found then
    raise exception 'Password change operation does not match' using errcode = '22023';
  end if;

  delete from auth.sessions where user_id = account_id;
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return code;
end;
$$;
