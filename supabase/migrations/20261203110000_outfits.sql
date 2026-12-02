create table public.outfit (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references auth.users (id) on delete cascade,
  visibility text not null default 'private'
    check (visibility in ('private', 'shared')),
  name text,
  occasions text[] not null default '{}',
  seasons text[] not null,
  is_favorite boolean not null default false,
  thumbnail_version_id uuid,
  thumbnail text generated always as (
    case when thumbnail_version_id is not null then
      owner_id::text || '/' || id::text || '/' ||
      thumbnail_version_id::text || '/thumb.webp'
    end
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1,
  deleted_at timestamptz,
  constraint outfit_seasons check (
    cardinality(seasons) between 1 and 4
    and array_position(seasons, null) is null
    and seasons <@ array['spring', 'summer', 'autumn', 'winter']
  ),
  constraint outfit_occasions check (
    array_position(occasions, null) is null
    and occasions <@ array['casual', 'office', 'event', 'sport', 'home', 'travel']
  )
);

create index outfit_owner_updated_id
  on public.outfit (owner_id, updated_at, id);

create function app_private.stamp_outfit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end;
$$;
revoke all on function app_private.stamp_outfit() from public, anon, authenticated;
create trigger stamp_outfit before update on public.outfit
for each row execute function app_private.stamp_outfit();

alter table public.outfit enable row level security;
revoke all on public.outfit from public, anon, authenticated;
grant select on public.outfit to authenticated;

create policy "Eligible accounts read their own outfits"
on public.outfit for select to authenticated
using (owner_id = (select auth.uid()) and (select public.can_access_private_data()));

create table public.outfit_item (
  id uuid primary key default gen_random_uuid(),
  outfit_id uuid not null references public.outfit (id) on delete cascade,
  item_id uuid references public.item (id) on delete set null,
  zone text not null check (
    zone in ('upper', 'lower', 'whole', 'feet', 'head', 'face', 'neck', 'waist', 'hands', 'global')
  ),
  layer_index smallint not null check (layer_index >= 0),
  position smallint not null default 0 check (position >= 0),
  transform jsonb not null default '{}'
    check (jsonb_typeof(transform) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1,
  deleted_at timestamptz
);

create unique index outfit_item_unique_item
  on public.outfit_item (outfit_id, item_id)
  where item_id is not null;
create unique index outfit_item_active_slot
  on public.outfit_item (outfit_id, zone, layer_index, position)
  where deleted_at is null;
create index outfit_item_outfit_updated_id
  on public.outfit_item (outfit_id, updated_at, id);

create function app_private.stamp_outfit_item()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end;
$$;
revoke all on function app_private.stamp_outfit_item() from public, anon, authenticated;
create trigger stamp_outfit_item before update on public.outfit_item
for each row execute function app_private.stamp_outfit_item();

alter table public.outfit_item enable row level security;
revoke all on public.outfit_item from public, anon, authenticated;
grant select on public.outfit_item to authenticated;

create policy "Eligible accounts read their own outfit items"
on public.outfit_item for select to authenticated
using (
  exists (
    select 1 from public.outfit
    where outfit.id = outfit_item.outfit_id
      and outfit.owner_id = (select auth.uid())
      and (select public.can_access_private_data())
  )
);

create function public.save_outfit(
  p_outfit_id uuid,
  p_name text,
  p_occasions text[],
  p_seasons text[],
  p_is_favorite boolean,
  p_thumbnail_version_id uuid,
  p_items jsonb
)
returns public.outfit
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid := (select auth.uid());
  saved public.outfit;
begin
  if v_owner_id is null then
    raise exception 'Outfit saving is unavailable' using errcode = '42501';
  end if;
  perform 1
  from app_private.account_security as security
  where security.user_id = v_owner_id
    and security.recovery_confirmed
    and not security.password_reset_required
    and security.recovery_operation_id is null
  for share;
  if not found or not public.can_access_private_data() then
    raise exception 'Outfit saving is unavailable' using errcode = '42501';
  end if;
  if p_outfit_id is null or p_is_favorite is null
    or p_seasons is null
    or cardinality(p_seasons) not between 1 and 4
    or array_position(p_seasons, null) is not null
    or not p_seasons <@ array['spring', 'summer', 'autumn', 'winter']
    or p_occasions is null
    or array_position(p_occasions, null) is not null
    or not p_occasions <@ array['casual', 'office', 'event', 'sport', 'home', 'travel']
    or p_items is null
    or jsonb_typeof(p_items) <> 'array'
  then
    raise exception 'Invalid outfit details' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as submitted(
      item_id uuid, zone text, layer_index smallint, position smallint, transform jsonb
    )
    left join public.item as wardrobe_item
      on wardrobe_item.id = submitted.item_id
      and wardrobe_item.owner_id = v_owner_id
      and wardrobe_item.deleted_at is null
      and wardrobe_item.archived_at is null
      and wardrobe_item.status = 'available'
    left join public.category as category
      on category.id = wardrobe_item.category_id
    where submitted.item_id is null
      or wardrobe_item.id is null
      or submitted.zone is distinct from category.zone
      or submitted.layer_index is null
      or submitted.position is null
      or submitted.transform is not null
        and jsonb_typeof(submitted.transform) <> 'object'
      or (
        category.zone = 'upper'
        and (
          submitted.layer_index not between 1 and 3
          or not submitted.layer_index = any(category.allowed_layers)
        )
      )
      or (
        category.zone = 'lower'
        and (
          submitted.layer_index not between 0 and 1
          or not submitted.layer_index = any(category.allowed_layers)
        )
      )
      or (
        category.zone = 'whole'
        and (
          submitted.layer_index <> 1
          or not submitted.layer_index = any(category.allowed_layers)
        )
      )
      or (
        category.zone in ('feet', 'head', 'face', 'neck', 'waist', 'hands', 'global')
        and submitted.layer_index <> 0
      )
      or (
        submitted.zone in ('head', 'face', 'neck', 'waist', 'hands', 'global')
        and submitted.position < 0
      )
      or (
        submitted.zone not in ('head', 'face', 'neck', 'waist', 'hands', 'global')
        and submitted.position <> 0
      )
  ) then
    raise exception 'An outfit slot contains an unavailable or incompatible item'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as submitted(item_id uuid)
    group by submitted.item_id
    having count(*) > 1
  ) then
    raise exception 'An item can only appear once in an outfit'
      using errcode = '23505';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as submitted(
      item_id uuid, zone text, layer_index smallint
    )
    where submitted.zone = 'whole'
      and exists (
        select 1
        from jsonb_to_recordset(p_items) as other_slot(
          zone text, layer_index smallint
        )
        where (other_slot.zone = 'upper' and other_slot.layer_index = 1)
          or (other_slot.zone = 'lower' and other_slot.layer_index = 1)
      )
  ) then
    raise exception 'A whole-body item conflicts with upper or lower base items'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as submitted(
      item_id uuid, zone text, layer_index smallint
    )
    where submitted.zone = 'lower'
      and submitted.layer_index = 0
      and not exists (
        select 1
        from jsonb_to_recordset(p_items) as main_item(
          item_id uuid, zone text, layer_index smallint
        )
        join public.item as wardrobe_item
          on wardrobe_item.id = main_item.item_id
          and wardrobe_item.owner_id = v_owner_id
        join public.category as category
          on category.id = wardrobe_item.category_id
        where (
          main_item.zone = 'whole'
          or (main_item.zone = 'lower' and main_item.layer_index = 1)
        )
          and category.allows_hosiery
      )
  ) then
    raise exception 'Hosiery requires an eligible lower-body item'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from jsonb_to_recordset(p_items) as slot(item_id uuid, zone text)
    where slot.zone = 'feet'
  ) or not (
    exists (
      select 1
      from jsonb_to_recordset(p_items) as slot(item_id uuid, zone text)
      where slot.zone = 'whole'
    )
    or (
      exists (
        select 1
        from jsonb_to_recordset(p_items) as slot(
          item_id uuid, zone text, layer_index smallint
        )
        where slot.zone = 'upper' and slot.layer_index = 1
      )
      and exists (
        select 1
        from jsonb_to_recordset(p_items) as slot(
          item_id uuid, zone text, layer_index smallint
        )
        where slot.zone = 'lower' and slot.layer_index = 1
      )
    )
  ) then
    raise exception 'A complete outfit needs a base and lower item or a whole-body item, plus footwear'
      using errcode = '22023';
  end if;

  insert into public.outfit (
    id, owner_id, name, occasions, seasons, is_favorite, thumbnail_version_id
  )
  values (
    p_outfit_id, v_owner_id, nullif(btrim(p_name), ''), p_occasions,
    p_seasons, p_is_favorite, p_thumbnail_version_id
  )
  on conflict (id) do update
  set name = excluded.name,
      occasions = excluded.occasions,
      seasons = excluded.seasons,
      is_favorite = excluded.is_favorite,
      thumbnail_version_id = excluded.thumbnail_version_id
  where outfit.owner_id = v_owner_id and outfit.deleted_at is null
  returning * into saved;

  if not found then
    raise exception 'The outfit is unavailable' using errcode = '42501';
  end if;

  update public.outfit_item
  set deleted_at = clock_timestamp()
  where outfit_id = p_outfit_id and deleted_at is null;

  insert into public.outfit_item (
    outfit_id, item_id, zone, layer_index, position, transform
  )
  select
    p_outfit_id, submitted.item_id, submitted.zone, submitted.layer_index,
    submitted.position, coalesce(submitted.transform, '{}'::jsonb)
  from jsonb_to_recordset(p_items) as submitted(
    item_id uuid, zone text, layer_index smallint, position smallint, transform jsonb
  )
  on conflict (outfit_id, item_id) where item_id is not null do update
  set zone = excluded.zone,
      layer_index = excluded.layer_index,
      position = excluded.position,
      transform = excluded.transform,
      deleted_at = null;

  return saved;
end;
$$;
revoke all on function public.save_outfit(uuid, text, text[], text[], boolean, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_outfit(uuid, text, text[], text[], boolean, uuid, jsonb)
  to authenticated;

create or replace function public.wardrobe_orphan_images(max_results integer default 500)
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
    and not exists (
      select 1 from public.outfit as outfit
      where outfit.owner_id = (select auth.uid())
        and outfit.deleted_at is null
        and outfit.id::text = split_part(object.name, '/', 2)
        and outfit.thumbnail_version_id::text = split_part(object.name, '/', 3)
    )
  order by object.created_at
  limit least(greatest(coalesce(max_results, 500), 1), 1000);
$$;
revoke all on function public.wardrobe_orphan_images(integer) from public, anon;
grant execute on function public.wardrobe_orphan_images(integer) to authenticated;
