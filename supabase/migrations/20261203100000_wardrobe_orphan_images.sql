-- Lists the caller's wardrobe images that no active item references, so the
-- client can remove leftovers from interrupted uploads. Recent objects are
-- skipped because an upload may still be waiting for its item row.
create function public.wardrobe_orphan_images(max_results integer default 500)
returns table (object_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select object.name
  from storage.objects as object
  where (select auth.uid()) is not null
    and (select public.can_access_private_data())
    and object.bucket_id = 'wardrobe-images'
    and object.owner_id = (select auth.uid()::text)
    and split_part(object.name, '/', 1) = (select auth.uid()::text)
    and object.created_at < now() - interval '24 hours'
    and not exists (
      select 1 from public.item as item
      where item.owner_id = (select auth.uid())
        and item.deleted_at is null
        and item.id::text = split_part(object.name, '/', 2)
        and item.image_version_id::text = split_part(object.name, '/', 3)
    )
  order by object.created_at
  limit least(greatest(coalesce(max_results, 500), 1), 1000);
$$;

revoke all on function public.wardrobe_orphan_images(integer) from public, anon;
grant execute on function public.wardrobe_orphan_images(integer) to authenticated;
