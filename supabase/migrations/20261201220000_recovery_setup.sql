create extension if not exists pgcrypto with schema extensions;

create function app_private.require_recovery_setup_session()
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  perform 1
  from auth.sessions as session
  join auth.users as account on account.id = session.user_id
  where session.id::text = auth.jwt() ->> 'session_id'
    and session.user_id = v_user_id
    and account.encrypted_password is not null
    and account.encrypted_password <> ''
  for key share of session;

  if not found then
    raise exception 'An active password session is required' using errcode = '42501';
  end if;

  return v_user_id;
end;
$$;
revoke all on function app_private.require_recovery_setup_session() from public, anon, authenticated;

create function public.create_recovery_setup_code()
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
      and not security.password_reset_required
      and security.recovery_operation_id is null;

  if not found then
    raise exception 'Recovery setup is unavailable' using errcode = '42501';
  end if;

  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return code;
end;
$$;
revoke all on function public.create_recovery_setup_code() from public, anon;
grant execute on function public.create_recovery_setup_code() to authenticated;

create function public.confirm_recovery_setup_code(code text)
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
  set recovery_confirmed = true
  where security.user_id = v_user_id
    and not security.recovery_confirmed
    and not security.password_reset_required
    and security.recovery_operation_id is null
    and security.recovery_code_hash = extensions.digest(code, 'sha256');

  if not found then
    raise exception 'Invalid recovery setup code' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.confirm_recovery_setup_code(text) from public, anon;
grant execute on function public.confirm_recovery_setup_code(text) to authenticated;
