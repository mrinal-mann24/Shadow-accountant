-- Written 10 Dec 2026. Data change only (auth.users.raw_app_meta_data.role), no schema change. Needs approval in chat
-- before it is run on Supabase VA. Same pattern as supabase/applied/2026-12-07-gagan-admin.sql.
--
-- Effect: peifu@karboncard.com (Pei) gets the Admin role (all clients and users, same as the 4 existing admins). It
-- applies on Pei's next page load (lib/auth/session.ts asks the auth server on every request). Nothing else changes.
--
-- Checked read-only on 10 Dec 2026: Pei has NOT signed in yet, so there is no auth.users row to update. Pei must sign in
-- to Shadow once with Microsoft first; then run this file. If run before that, step 0 stops it and nothing changes.

begin;

-- 0. Stop unless Pei has exactly one account and no role yet (never overwrite an existing role).
do $$
declare n int;
begin
  select count(*) into n from auth.users where lower(email) = 'peifu@karboncard.com';
  if n <> 1 then raise exception 'expected 1 account for peifu@karboncard.com, found % (has Pei signed in yet?): stopping', n; end if;
  select count(*) into n from auth.users where lower(email) = 'peifu@karboncard.com' and raw_app_meta_data->>'role' is not null;
  if n <> 0 then raise exception 'Pei already has a role: stopping'; end if;
end $$;

-- 1. Give the Admin role.
update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'admin')
where lower(email) = 'peifu@karboncard.com'
  and raw_app_meta_data->>'role' is null;

-- 2. Verify.
do $$
declare n int;
begin
  select count(*) into n from auth.users where lower(email) = 'peifu@karboncard.com' and raw_app_meta_data->>'role' = 'admin';
  if n <> 1 then raise exception 'expected Pei as admin, found %: stopping', n; end if;
end $$;

commit;

-- Rollback (Pei back to no role):
-- update auth.users set raw_app_meta_data = raw_app_meta_data - 'role' where lower(email) = 'peifu@karboncard.com';
