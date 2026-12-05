-- =============================================================================
-- Migration: 0005_disable_public_signup.sql
-- Purpose:
--   Disable public account registration at the database layer.
--   1. Replace public.lb_signup(text, text) so any direct invocation fails with
--      PUBLIC_SIGNUP_DISABLED.
--   2. Revoke EXECUTE on public.lb_signup(text, text) from PUBLIC, anon, and
--      authenticated so PostgREST / Publishable Key clients cannot invoke it.
-- Safety: Preserves all existing users, sessions, and manual SQL account creation.
-- =============================================================================

begin;

create or replace function public.lb_signup(p_username text, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
begin
  raise exception 'PUBLIC_SIGNUP_DISABLED: Public registration is disabled. Accounts must be created manually by an administrator.';
end;
$$;

revoke all on function public.lb_signup(text, text) from public, anon, authenticated;

commit;
