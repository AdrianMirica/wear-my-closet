create or replace function public.account_deletion_objects(account_id uuid, operation_id uuid)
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

  if exists (
    select 1 from storage.objects as object
    where (object.owner_id = account_id::text
      or object.owner = account_id
      or split_part(object.name, '/', 1) = account_id::text)
      and ((object.owner_id is not null and object.owner_id <> account_id::text)
        or (object.owner is not null and object.owner <> account_id))
  ) then
    raise exception 'Storage ownership is inconsistent' using errcode = '55000';
  end if;

  return query
  select object.bucket_id, object.name
  from storage.objects as object
  where object.owner_id = account_id::text
    or object.owner = account_id
    or (split_part(object.name, '/', 1) = account_id::text
      and object.owner_id is null and object.owner is null);
end;
$$;

create or replace function public.mark_account_deletion_ready(account_id uuid, operation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.account_deletion_objects(account_id, operation_id)) then
    raise exception 'Account objects remain' using errcode = '55000';
  end if;
  delete from app_private.completed_deletions
  where created_at < clock_timestamp() - interval '25 hours';
  insert into app_private.completed_deletions (operation_hash)
  values (extensions.digest(operation_id::text, 'sha256'))
  on conflict do nothing;
end;
$$;
