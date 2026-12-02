create function public.rotate_recovery_code(account_id uuid, session_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  code text := encode(extensions.gen_random_bytes(16), 'hex');
begin
  if account_id is null or session_id is null then
    raise exception 'Invalid recovery rotation request' using errcode = '22023';
  end if;

  perform 1 from app_private.account_security as security
  where security.user_id = account_id
    and security.recovery_confirmed
    and not security.password_reset_required
    and not security.recovery_rotation_pending
    and security.recovery_operation_id is null
  for update;
  if not found then
    raise exception 'Recovery rotation is unavailable' using errcode = '42501';
  end if;

  perform 1 from auth.sessions as session
  where session.id = session_id and session.user_id = account_id
  for key share;
  if not found then
    raise exception 'An active session is required' using errcode = '42501';
  end if;

  update app_private.account_security as security
  set recovery_code_hash = extensions.digest(code, 'sha256'),
      recovery_confirmed = false,
      password_reset_required = true,
      recovery_rotation_pending = true
  where security.user_id = account_id;
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return code;
end;
$$;
revoke all on function public.rotate_recovery_code(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.rotate_recovery_code(uuid, uuid)
  to service_role;
