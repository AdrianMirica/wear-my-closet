create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;

create table app_private.account_security (
  user_id uuid primary key references auth.users (id) on delete cascade,
  recovery_code_hash bytea,
  recovery_confirmed boolean not null default false,
  password_reset_required boolean not null default false,
  recovery_operation_id uuid,
  recovery_started_at timestamptz,
  constraint recovery_hash_size check (
    recovery_code_hash is null or octet_length(recovery_code_hash) = 32
  ),
  constraint confirmed_recovery_has_hash check (
    not recovery_confirmed or recovery_code_hash is not null
  ),
  constraint recovery_operation_has_start check (
    (recovery_operation_id is null) = (recovery_started_at is null)
  )
);
revoke all on app_private.account_security from public, anon, authenticated;

create function public.can_access_private_data()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.sessions as session
    join app_private.account_security as security
      on security.user_id = session.user_id
    where session.id::text = (select auth.jwt()) ->> 'session_id'
      and session.user_id = (select auth.uid())
      and security.recovery_confirmed
      and not security.password_reset_required
      and security.recovery_operation_id is null
  );
$$;
revoke all on function public.can_access_private_data() from public, anon;
grant execute on function public.can_access_private_data() to authenticated;

create table public.profile (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  locale text not null default 'ro' check (locale in ('ro', 'en')),
  location text,
  mannequin_config jsonb not null default '{}'::jsonb,
  preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.profile enable row level security;
revoke all on public.profile from public, anon, authenticated;
grant select, insert, update on public.profile to authenticated;

create policy "Users read their own profile"
on public.profile for select to authenticated
using (id = (select auth.uid()) and (select public.can_access_private_data()));

create policy "Users create their own profile"
on public.profile for insert to authenticated
with check (id = (select auth.uid()) and (select public.can_access_private_data()));

create policy "Users update their own profile"
on public.profile for update to authenticated
using (id = (select auth.uid()) and (select public.can_access_private_data()))
with check (id = (select auth.uid()) and (select public.can_access_private_data()));

create table public.household (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.household enable row level security;
revoke all on public.household from public, anon, authenticated;

create table public.household_member (
  household_id uuid not null references public.household (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);
alter table public.household_member enable row level security;
revoke all on public.household_member from public, anon, authenticated;
