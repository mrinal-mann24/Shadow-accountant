-- APPLIED 7 Dec 2026 on Supabase VA (approved in chat). Verified role = admin. Rollback at the end.
-- Written 7 Dec 2026. Data change only (auth.users.raw_app_meta_data.role), no schema change. Needs approval in chat
-- before it is run on Supabase VA.
--
-- Effect: gagan.m@karboncard.com gets the Admin role (all clients and users, same as the 3 existing admins). It applies
-- on Gagan's next page load (lib/auth/session.ts asks the auth server on every request). Nothing else changes.
--
-- Checked read-only on 7 Dec 2026: Gagan signed in with Microsoft (azure) on 2 Dec, has no role, is not in vas and not
-- in team_members. The previous app_metadata had no role key, so the rollback removes it.

begin;

update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'admin')
where lower(email) = 'gagan.m@karboncard.com'
  and raw_app_meta_data->>'role' is null;

do $$
declare n int;
begin
  select count(*) into n from auth.users where lower(email) = 'gagan.m@karboncard.com' and raw_app_meta_data->>'role' = 'admin';
  if n <> 1 then raise exception 'expected Gagan as admin, found %: stopping', n; end if;
end $$;

commit;

-- Rollback (Gagan back to no role):
-- update auth.users set raw_app_meta_data = raw_app_meta_data - 'role' where lower(email) = 'gagan.m@karboncard.com';
