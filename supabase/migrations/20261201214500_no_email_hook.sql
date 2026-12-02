create function public.hook_send_email(event jsonb)
returns jsonb
language sql
set search_path = ''
as $$
  select '{}'::jsonb;
$$;

revoke all on function public.hook_send_email(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_send_email(jsonb) to supabase_auth_admin;
