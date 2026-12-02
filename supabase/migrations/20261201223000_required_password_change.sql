alter table app_private.account_security
  add column recovery_rotation_pending boolean not null default false,
  add constraint recovery_rotation_state_valid check (
    not recovery_rotation_pending
    or (password_reset_required and not recovery_confirmed and recovery_operation_id is null)
  );

create or replace function public.create_recovery_setup_code()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := app_private.require_recovery_setup_session();
  code text := encode(extensions.gen_random_bytes(16), 'hex');
begin
  insert into app_private.account_security as security (user_id, recovery_code_hash)
  values (v_user_id, extensions.digest(code, 'sha256'))
  on conflict (user_id) do update
    set recovery_code_hash = excluded.recovery_code_hash
    where not security.recovery_confirmed
      and (not security.password_reset_required or security.recovery_rotation_pending)
      and security.recovery_operation_id is null;

  if not found then
    raise exception 'Recovery setup is unavailable' using errcode = '42501';
  end if;

  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return code;
end;
$$;

create or replace function public.confirm_recovery_setup_code(code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := app_private.require_recovery_setup_session();
begin
  if code is null or code !~ '^[0-9a-f]{32}$' then
    raise exception 'Invalid recovery setup code' using errcode = '22023';
  end if;

  update app_private.account_security as security
  set recovery_confirmed = true,
      password_reset_required = case
        when security.recovery_rotation_pending then false
        else security.password_reset_required
      end,
      recovery_rotation_pending = false
  where security.user_id = v_user_id
    and not security.recovery_confirmed
    and (not security.password_reset_required or security.recovery_rotation_pending)
    and security.recovery_operation_id is null
    and security.recovery_code_hash = extensions.digest(code, 'sha256');

  if not found then
    raise exception 'Invalid recovery setup code' using errcode = '22023';
  end if;
end;
$$;

create function public.reserve_required_password_change(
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
    and security.password_reset_required
    and security.recovery_confirmed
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
  set recovery_operation_id = operation_id,
      recovery_started_at = clock_timestamp(),
      recovery_operation_kind = 'password_change'
  where security.user_id = account_id;
end;
$$;
revoke all on function public.reserve_required_password_change(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_required_password_change(uuid, uuid, uuid)
  to service_role;

create function public.cancel_required_password_change(account_id uuid, operation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update app_private.account_security as security
  set recovery_operation_id = null, recovery_started_at = null,
      recovery_operation_kind = null
  where security.user_id = account_id
    and security.recovery_operation_id = operation_id
    and security.recovery_operation_kind = 'password_change'
    and security.password_reset_required;

  if not found then
    raise exception 'Password change operation does not match' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.cancel_required_password_change(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.cancel_required_password_change(uuid, uuid)
  to service_role;

create function public.finish_required_password_change(account_id uuid, operation_id uuid)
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
    and security.recovery_operation_kind = 'password_change'
    and security.password_reset_required;

  if not found then
    raise exception 'Password change operation does not match' using errcode = '22023';
  end if;

  delete from auth.sessions where user_id = account_id;
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return code;
end;
$$;
revoke all on function public.finish_required_password_change(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.finish_required_password_change(uuid, uuid)
  to service_role;
