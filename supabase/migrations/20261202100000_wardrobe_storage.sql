insert into storage.buckets (id, name, public, allowed_mime_types)
values ('wardrobe-images', 'wardrobe-images', false, array['image/webp']);

create function app_private.guard_wardrobe_upload()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  account_id uuid;
begin
  if new.name !~ (
    '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/' ||
    '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/' ||
    '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/' ||
    '(cutout|thumb|original)\.webp$'
  ) then
    raise exception 'Invalid wardrobe image path' using errcode = '22023';
  end if;
  account_id := split_part(new.name, '/', 1)::uuid;
  if new.owner_id is distinct from account_id::text
    or (new.owner is not null and new.owner <> account_id) then
    raise exception 'Invalid wardrobe image owner' using errcode = '42501';
  end if;

  -- The Storage preflight rolls back. The final metadata write must also
  -- serialize with account deletion, which locks the same row for update.
  perform 1 from app_private.account_security as security
  where security.user_id = account_id
    and security.recovery_confirmed
    and not security.password_reset_required
    and security.recovery_operation_id is null
  for share;
  if not found then
    raise exception 'Wardrobe uploads are unavailable for this account' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function app_private.guard_wardrobe_upload()
  from public, anon, authenticated;

create trigger guard_wardrobe_upload
before insert or update of bucket_id, name, owner, owner_id on storage.objects
for each row when (new.bucket_id = 'wardrobe-images')
execute function app_private.guard_wardrobe_upload();

create policy "Owners access wardrobe images through authenticated routes"
on storage.objects for select to authenticated
using (
  bucket_id = 'wardrobe-images'
  and owner_id = (select auth.uid()::text)
  and split_part(name, '/', 1) = (select auth.uid()::text)
  and (select public.can_access_private_data())
  and (
    storage.allow_only_operation('object.get_authenticated')
    or storage.allow_only_operation('object.delete')
    or storage.allow_only_operation('object.delete_many')
  )
);

create policy "Owners upload new wardrobe images"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'wardrobe-images'
  and owner_id = (select auth.uid()::text)
  and split_part(name, '/', 1) = (select auth.uid()::text)
  and (select public.can_access_private_data())
  and storage.allow_only_operation('object.upload')
);

create policy "Owners delete their wardrobe images"
on storage.objects for delete to authenticated
using (
  bucket_id = 'wardrobe-images'
  and owner_id = (select auth.uid()::text)
  and split_part(name, '/', 1) = (select auth.uid()::text)
  and (select public.can_access_private_data())
  and (
    storage.allow_only_operation('object.delete')
    or storage.allow_only_operation('object.delete_many')
  )
);
