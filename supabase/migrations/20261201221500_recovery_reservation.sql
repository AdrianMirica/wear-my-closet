alter table app_private.account_security
  add column recovery_operation_kind text;
update app_private.account_security
  set recovery_operation_kind = 'password_recovery'
  where recovery_operation_id is not null;
alter table app_private.account_security
  add constraint recovery_operation_kind_valid check (
    (recovery_operation_id is null and recovery_operation_kind is null)
    or (recovery_operation_id is not null
      and recovery_operation_kind is not null
      and recovery_operation_kind in ('password_recovery', 'password_change'))
  );

create table app_private.recovery_attempt_window (
  scope text not null check (scope in ('account', 'ip')),
  identifier_hash bytea not null check (octet_length(identifier_hash) = 32),
  started_at timestamptz not null,
  attempts integer not null check (attempts > 0),
  primary key (scope, identifier_hash)
);
create index recovery_attempt_window_started_at
  on app_private.recovery_attempt_window (started_at);
revoke all on app_private.recovery_attempt_window from public, anon, authenticated;

create function public.reserve_password_recovery(
  account_email text,
  code_hash text,
  client_ip inet,
  operation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(btrim(account_email));
  now_at timestamptz := clock_timestamp();
  account_attempts integer;
  ip_attempts integer;
  reserved_user uuid;
begin
  if normalized_email is null or length(normalized_email) not between 3 and 320
    or code_hash is null or code_hash !~ '^[0-9a-f]{64}$'
    or client_ip is null or masklen(client_ip) <> (case family(client_ip) when 4 then 32 else 128 end)
    or operation_id is null then
    raise exception 'Invalid recovery reservation input' using errcode = '22023';
  end if;

  insert into app_private.recovery_attempt_window as attempts
    (scope, identifier_hash, started_at, attempts)
  values ('account', extensions.digest(normalized_email, 'sha256'), now_at, 1)
  on conflict (scope, identifier_hash) do update
  set started_at = case
        when attempts.started_at <= now_at - interval '15 minutes' then now_at
        else attempts.started_at
      end,
      attempts = case
        when attempts.started_at <= now_at - interval '15 minutes' then 1
        else least(attempts.attempts + 1, 21)
      end
  returning attempts.attempts into account_attempts;

  insert into app_private.recovery_attempt_window as attempts
    (scope, identifier_hash, started_at, attempts)
  values ('ip', extensions.digest(host(client_ip), 'sha256'), now_at, 1)
  on conflict (scope, identifier_hash) do update
  set started_at = case
        when attempts.started_at <= now_at - interval '15 minutes' then now_at
        else attempts.started_at
      end,
      attempts = case
        when attempts.started_at <= now_at - interval '15 minutes' then 1
        else least(attempts.attempts + 1, 21)
      end
  returning attempts.attempts into ip_attempts;

  with expired as (
    select scope, identifier_hash
    from app_private.recovery_attempt_window
    where started_at < now_at - interval '24 hours'
    order by started_at
    for update skip locked
    limit 20
  )
  delete from app_private.recovery_attempt_window as attempts
  using expired
  where attempts.scope = expired.scope and attempts.identifier_hash = expired.identifier_hash;

  if account_attempts > 5 or ip_attempts > 20 then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  update app_private.account_security as security
  set password_reset_required = true,
      recovery_operation_id = operation_id,
      recovery_started_at = now_at,
      recovery_operation_kind = 'password_recovery'
  from auth.users as account
  where security.user_id = account.id
    and lower(account.email) = normalized_email
    and account.encrypted_password is not null
    and account.encrypted_password <> ''
    and security.recovery_confirmed
    and security.recovery_code_hash = decode(code_hash, 'hex')
    and security.recovery_operation_id is null
  returning security.user_id into reserved_user;

  if reserved_user is null then
    if exists (
      select 1
      from app_private.account_security as security
      join auth.users as account on account.id = security.user_id
      where lower(account.email) = normalized_email
        and security.recovery_confirmed
        and security.recovery_code_hash = decode(code_hash, 'hex')
        and security.recovery_operation_id is not null
    ) then
      return jsonb_build_object('status', 'pending');
    end if;
    return jsonb_build_object('status', 'rejected');
  end if;

  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return jsonb_build_object(
    'status', 'reserved',
    'user_id', reserved_user,
    'operation_id', operation_id,
    'temporary_password', encode(extensions.gen_random_bytes(24), 'hex')
  );
end;
$$;
revoke all on function public.reserve_password_recovery(text, text, inet, uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_password_recovery(text, text, inet, uuid)
  to service_role;

create function public.finish_password_recovery(account_id uuid, operation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from app_private.account_security as security
  where security.user_id = account_id
    and security.recovery_operation_id = operation_id
    and security.recovery_operation_kind = 'password_recovery'
    and security.password_reset_required
  for update;

  if not found then
    raise exception 'Recovery operation does not match' using errcode = '22023';
  end if;

  delete from auth.sessions where user_id = account_id;
  update app_private.account_security as security
  set recovery_operation_id = null, recovery_started_at = null,
      recovery_operation_kind = null
  where security.user_id = account_id;
end;
$$;
revoke all on function public.finish_password_recovery(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.finish_password_recovery(uuid, uuid)
  to service_role;
