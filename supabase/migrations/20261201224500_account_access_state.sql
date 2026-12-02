create function public.get_account_access_state()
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
revoke all on function public.get_account_access_state() from public, anon;
grant execute on function public.get_account_access_state() to authenticated;
