create table public.category_group (
  code text primary key,
  position smallint not null unique
);

create table public.category (
  id uuid primary key default gen_random_uuid(),
  code text unique,
  owner_id uuid references auth.users (id) on delete cascade,
  template_id uuid references public.category (id),
  custom_name text,
  group_code text not null references public.category_group (code),
  zone text not null check (zone in ('upper', 'lower', 'whole', 'feet', 'head', 'face', 'neck', 'waist', 'hands', 'global')),
  allowed_layers smallint[] not null,
  covers text[] not null,
  allows_hosiery boolean not null default false,
  constraint category_source check (
    (code is not null and owner_id is null and template_id is null and custom_name is null)
    or (code is null and owner_id is not null and template_id is not null
      and custom_name is not null and char_length(custom_name) between 1 and 80)
  )
);
create unique index category_custom_name
  on public.category (owner_id, group_code, lower(custom_name))
  where owner_id is not null;

alter table public.category_group enable row level security;
alter table public.category enable row level security;
revoke all on public.category_group, public.category from public, anon, authenticated;
grant select on public.category_group, public.category to authenticated;

create policy "Eligible accounts read wardrobe groups"
on public.category_group for select to authenticated
using ((select public.can_access_private_data()));

create policy "Eligible accounts read built-in and their own categories"
on public.category for select to authenticated
using (
  (owner_id is null or owner_id = (select auth.uid()))
  and (select public.can_access_private_data())
);

create function public.create_custom_category(base_category_id uuid, name text)
returns public.category
language plpgsql
security definer
set search_path = ''
as $$
declare
  created public.category;
begin
  if not public.can_access_private_data() then
    raise exception 'Custom categories are unavailable' using errcode = '42501';
  end if;

  insert into public.category (
    owner_id, template_id, custom_name, group_code, zone,
    allowed_layers, covers, allows_hosiery
  )
  select auth.uid(), base.id, btrim(name), base.group_code, base.zone,
    base.allowed_layers, base.covers, base.allows_hosiery
  from public.category as base
  where base.id = base_category_id and base.owner_id is null
  returning * into created;
  if not found then
    raise exception 'A built-in category is required' using errcode = '22023';
  end if;
  return created;
end;
$$;
revoke all on function public.create_custom_category(uuid, text) from public, anon, authenticated;
grant execute on function public.create_custom_category(uuid, text) to authenticated;

insert into public.category_group (code, position) values
  ('tops', 1), ('shirts', 2), ('knitwear', 3), ('jackets', 4),
  ('coats', 5), ('trousers', 6), ('skirts', 7), ('dresses', 8),
  ('hosiery', 9), ('footwear', 10), ('bags', 11), ('accessories', 12);

insert into public.category (group_code, zone, allowed_layers, covers, allows_hosiery, code)
select mapping.group_code, mapping.zone, mapping.layers::smallint[],
  mapping.covered::text[], mapping.hosiery, code
from (values
  ('tops', 'upper', '{1}', '{}', false, '{t-shirt,tank-top,top,bodysuit,polo,turtleneck}'),
  ('shirts', 'upper', '{1,2}', '{}', false, '{shirt,blouse}'),
  ('knitwear', 'upper', '{2}', '{}', false, '{sweater,cardigan,sweatshirt,knit-vest}'),
  ('jackets', 'upper', '{2,3}', '{}', false, '{blazer,denim-jacket,leather-jacket}'),
  ('coats', 'upper', '{3}', '{}', false, '{coat,trench-coat,parka,puffer-jacket}'),
  ('trousers', 'lower', '{1}', '{}', false, '{trousers,jeans,sweatpants,thick-leggings}'),
  ('trousers', 'lower', '{1}', '{}', true, '{shorts}'),
  ('skirts', 'lower', '{1}', '{}', true, '{mini-skirt,midi-skirt,maxi-skirt}'),
  ('dresses', 'whole', '{1}', '{upper,lower}', true, '{dress,short-jumpsuit}'),
  ('dresses', 'whole', '{1}', '{upper,lower}', false, '{jumpsuit,coverall}'),
  ('hosiery', 'lower', '{0}', '{}', false, '{socks,tights,thin-leggings}'),
  ('footwear', 'feet', '{}', '{}', false, '{sneakers,shoes,ankle-boots,boots,sandals,ballet-flats,loafers}'),
  ('bags', 'global', '{}', '{}', false, '{handbag,bag,backpack,clutch}'),
  ('accessories', 'head', '{}', '{}', false, '{hat,cap,beanie}'),
  ('accessories', 'face', '{}', '{}', false, '{glasses,earrings}'),
  ('accessories', 'neck', '{}', '{}', false, '{necklace,scarf,winter-scarf,tie}'),
  ('accessories', 'waist', '{}', '{}', false, '{belt}'),
  ('accessories', 'hands', '{}', '{}', false, '{watch,bracelet,ring,gloves}'),
  ('accessories', 'global', '{}', '{}', false, '{umbrella}')
) as mapping (group_code, zone, layers, covered, hosiery, codes)
cross join lateral unnest(mapping.codes::text[]) as types(code);

create table public.item (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  visibility text not null default 'private' check (visibility in ('private', 'shared')),
  category_id uuid not null references public.category (id),
  colors jsonb not null,
  materials text[] not null default '{}',
  pattern text check (pattern in ('solid', 'striped', 'checked', 'floral', 'polka-dot', 'animal-print', 'graphic')),
  sleeve_length text check (sleeve_length in ('sleeveless', 'short', 'long')),
  seasons text[] not null,
  warmth smallint not null check (warmth between 1 and 5),
  occasions text[] not null default '{}',
  status text not null default 'available' check (status in ('available', 'laundry', 'lent', 'repair', 'donate')),
  brand text,
  size text,
  price numeric(12, 2) check (price >= 0 and price < 'Infinity'::numeric),
  purchased_at date,
  notes text,
  waterproof boolean,
  image_version_id uuid not null,
  image_is_cutout boolean not null,
  has_original boolean not null default false,
  image_cutout text generated always as (
    owner_id::text || '/' || id::text || '/' || image_version_id::text || '/cutout.webp'
  ) stored,
  image_thumb text generated always as (
    owner_id::text || '/' || id::text || '/' || image_version_id::text || '/thumb.webp'
  ) stored,
  image_original text generated always as (
    case when has_original then
      owner_id::text || '/' || id::text || '/' || image_version_id::text || '/original.webp'
    end
  ) stored,
  image_hash text not null check (image_hash ~ '^[0-9a-f]{64}$'),
  ai_suggested jsonb,
  anchor_adjust jsonb not null default '{}',
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version bigint not null default 1,
  deleted_at timestamptz,
  constraint item_materials check (
    array_position(materials, null) is null and materials <@ array[
      'cotton', 'linen', 'wool', 'cashmere', 'denim', 'leather', 'synthetic',
      'silk', 'knit', 'suede', 'textile', 'rubber'
    ]
  ),
  constraint item_seasons check (
    cardinality(seasons) between 1 and 4 and array_position(seasons, null) is null
    and seasons <@ array['spring', 'summer', 'autumn', 'winter']
  ),
  constraint item_colors check (
    case when jsonb_typeof(colors) = 'array' then
      jsonb_array_length(colors) between 1 and 3
      and jsonb_array_length(jsonb_path_query_array(colors,
        'strict $[*] ? (@.type() == "object" && @.paletteKey.type() == "string" && @.paletteKey != "" && @.hex.type() == "string" && @.hex like_regex "^#[0-9a-fA-F]{6}$" && @.percentage.type() == "number" && @.percentage >= 0 && @.percentage <= 100)'))
        = jsonb_array_length(colors)
    else false end
  ),
  constraint item_anchor_object check (jsonb_typeof(anchor_adjust) = 'object')
);

create index item_owner_updated_id on public.item (owner_id, updated_at, id);
create index item_owner_category on public.item (owner_id, category_id);

create function app_private.stamp_wardrobe_item()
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
revoke all on function app_private.stamp_wardrobe_item() from public, anon, authenticated;
create trigger stamp_wardrobe_item before update on public.item
for each row execute function app_private.stamp_wardrobe_item();

alter table public.item enable row level security;
revoke all on public.item from public, anon, authenticated;
grant select on public.item to authenticated;
grant insert (id, owner_id, visibility, category_id, colors, materials, pattern,
  sleeve_length, seasons, warmth, occasions, status, brand, size, price,
  purchased_at, notes, waterproof, image_version_id, image_is_cutout,
  has_original, image_hash, anchor_adjust) on public.item to authenticated;
grant update (visibility, category_id, colors, materials, pattern,
  sleeve_length, seasons, warmth, occasions, status, brand, size, price,
  purchased_at, notes, waterproof, image_version_id, image_is_cutout,
  has_original, image_hash, anchor_adjust, archived_at, deleted_at) on public.item to authenticated;

create policy "Eligible accounts read their own wardrobe items"
on public.item for select to authenticated
using (owner_id = (select auth.uid()) and (select public.can_access_private_data()));

create policy "Eligible accounts create their own wardrobe items"
on public.item for insert to authenticated
with check (
  owner_id = (select auth.uid()) and (select public.can_access_private_data())
  and exists (
    select 1 from public.category
    where id = item.category_id
      and (item.sleeve_length is null or zone in ('upper', 'whole'))
  )
);

create policy "Eligible accounts update their own wardrobe items"
on public.item for update to authenticated
using (owner_id = (select auth.uid()) and (select public.can_access_private_data()))
with check (
  owner_id = (select auth.uid()) and (select public.can_access_private_data())
  and exists (
    select 1 from public.category
    where id = item.category_id
      and (item.sleeve_length is null or zone in ('upper', 'whole'))
  )
);
