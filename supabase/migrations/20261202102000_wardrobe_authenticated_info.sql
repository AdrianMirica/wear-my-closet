alter policy "Owners access wardrobe images through authenticated routes"
on storage.objects
using (
  bucket_id = 'wardrobe-images'
  and owner_id = (select auth.uid()::text)
  and split_part(name, '/', 1) = (select auth.uid()::text)
  and (select public.can_access_private_data())
  and (
    storage.allow_only_operation('object.get_authenticated')
    or storage.allow_only_operation('object.get_authenticated_info')
    or storage.allow_only_operation('object.delete')
    or storage.allow_only_operation('object.delete_many')
  )
);
