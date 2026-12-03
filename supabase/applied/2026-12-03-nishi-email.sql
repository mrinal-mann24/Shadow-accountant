-- APPLIED 3 Dec 2026 on Supabase VA (approved in chat). Backup row: team_members_backup_2026_12_03. Rollback at the end.
-- Written 3 Dec 2026. Data change only, no schema change. Needs approval in chat before it is run on Supabase VA.
--
-- Effect: Nishi (intern under Puneeth) gets the Intern role on her next page load and sees only Zam Steel
-- ("Azam <> AIA", 0 sub-groups), the one client listed for her in team_members. Nothing else changes.
--
-- Checked read-only on 3 Dec 2026: she signed in with Microsoft (azure, email confirmed) at 12:32 IST, has no
-- app_metadata.role, is not in vas, and no other intern entry uses this email. No backup row for today exists yet.
-- Same pattern as supabase/applied/2026-12-02-intern-emails.sql. Run the whole file in one go (one transaction).

begin;

-- 0. Stop unless exactly one intern is named Nishi and she has no email yet.
do $$
declare v jsonb; n int;
begin
  select value::jsonb into v from settings where key = 'team_members';
  if v is null or jsonb_typeof(v->'interns') is distinct from 'array' then
    raise exception 'team_members.interns is missing: stopping';
  end if;
  select count(*) into n from jsonb_array_elements(v->'interns') i
    where i->>'name' = 'Nishi' and coalesce(i->>'teams_email', '') = '';
  if n <> 1 then
    raise exception 'expected exactly one Nishi with no email, found %: stopping', n;
  end if;
end $$;

-- 1. Backup of the current value (a plain insert: stops the file if today's backup already exists).
insert into settings (key, value, note)
select 'team_members_backup_2026_12_03', value, 'Backup before Nishi''s email was added (rollback for 2026-12-03-nishi-email.sql)'
from settings where key = 'team_members';

-- 2. Add teams_email to Nishi only. Every other field and entry stays as it is.
update settings s
set value = (
  select jsonb_set(
           x.v,
           '{interns}',
           (select jsonb_agg(
                     case when t.i->>'name' = 'Nishi'
                          then t.i || jsonb_build_object('teams_email', 'nishi.jain@karboncard.com')
                          else t.i end
                     order by t.ord)
            from jsonb_array_elements(x.v->'interns') with ordinality as t(i, ord))
         )::text
  from (select s.value::jsonb as v) x
)
where s.key = 'team_members';

-- 3. Verify against the backup: only Nishi gained an email, nothing else changed.
do $$
declare new_v jsonb; old_v jsonb; changed int; ok boolean;
begin
  select value::jsonb into new_v from settings where key = 'team_members';
  select value::jsonb into old_v from settings where key = 'team_members_backup_2026_12_03';
  select count(*) into changed
    from jsonb_array_elements(new_v->'interns') n
    join jsonb_array_elements(old_v->'interns') o on o->>'name' = n->>'name'
    where n is distinct from o;
  select (n->>'teams_email') = 'nishi.jain@karboncard.com' into ok
    from jsonb_array_elements(new_v->'interns') n where n->>'name' = 'Nishi';
  if changed <> 1 or not coalesce(ok, false)
     or (new_v - 'interns') <> (old_v - 'interns')
     or jsonb_array_length(new_v->'interns') <> jsonb_array_length(old_v->'interns') then
    raise exception 'check failed: % entries changed, Nishi email set: %', changed, ok;
  end if;
end $$;

commit;

-- Rollback (puts the old value back, then removes the backup row):
-- update settings set value = (select value from settings where key = 'team_members_backup_2026_12_03') where key = 'team_members';
-- delete from settings where key = 'team_members_backup_2026_12_03';
