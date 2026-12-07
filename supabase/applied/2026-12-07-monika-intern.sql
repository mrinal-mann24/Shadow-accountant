-- APPLIED 7 Dec 2026 on Supabase VA (approved in chat). Backup row: team_members_backup_2026_12_07. Rollback at the end.
-- Written 7 Dec 2026. Data change only (settings.team_members), no schema change. Needs approval in chat before it is
-- run on Supabase VA.
--
-- Effect: new intern Monika SM (monika.sm@karboncard.com) under Gayathri, on A and F Enterprises (with its Mysore
-- group) and Root Botanie. She gets the Intern role on her first page load after she signs in with Microsoft.
-- Nothing else changes.
--
-- Checked read-only on 7 Dec 2026: no intern entry named Monika SM or using this email; she has not signed in yet;
-- Gayathri (8a484ab8-bbde-4104-817b-5dc5b9b3f144) is active and owns both clients. Same pattern as
-- supabase/applied/2026-12-03-nishi-email.sql. Run the whole file in one go (one transaction).

begin;

-- 0. Stop unless the email is unused and both clients still belong to Gayathri.
do $$
declare v jsonb; n int;
begin
  select value::jsonb into v from settings where key = 'team_members';
  if v is null or jsonb_typeof(v->'interns') is distinct from 'array' then
    raise exception 'team_members.interns is missing: stopping';
  end if;
  select count(*) into n from jsonb_array_elements(v->'interns') i
    where lower(coalesce(i->>'teams_email', '')) = 'monika.sm@karboncard.com' or i->>'name' = 'Monika SM';
  if n <> 0 then raise exception 'Monika SM is already in team_members: stopping'; end if;
  select count(*) into n from clients
    where client_id in ('3101eaf0-077e-4e31-aa42-4e2a2cc2024d', '8e2916bc-f40d-42c5-b3cd-7798314b285b')
      and va_id = '8a484ab8-bbde-4104-817b-5dc5b9b3f144';
  if n <> 2 then raise exception 'expected both clients with Gayathri, found %: stopping', n; end if;
end $$;

-- 1. Backup of the current value (a plain insert: stops the file if today's backup already exists).
insert into settings (key, value, note)
select 'team_members_backup_2026_12_07', value, 'Backup before Monika SM was added (rollback for 2026-12-07-monika-intern.sql)'
from settings where key = 'team_members';

-- 2. Append Monika SM. Every other entry stays as it is.
update settings
set value = jsonb_set(
      value::jsonb,
      '{interns}',
      (value::jsonb->'interns') || jsonb_build_array(jsonb_build_object(
        'name', 'Monika SM',
        'client_ids', jsonb_build_array('3101eaf0-077e-4e31-aa42-4e2a2cc2024d', '8e2916bc-f40d-42c5-b3cd-7798314b285b'),
        'teams_email', 'monika.sm@karboncard.com',
        'senior_va_id', '8a484ab8-bbde-4104-817b-5dc5b9b3f144'))
    )::text
where key = 'team_members';

-- 3. Verify against the backup: one entry added, old entries and other keys unchanged.
do $$
declare new_v jsonb; old_v jsonb;
begin
  select value::jsonb into new_v from settings where key = 'team_members';
  select value::jsonb into old_v from settings where key = 'team_members_backup_2026_12_07';
  if jsonb_array_length(new_v->'interns') <> jsonb_array_length(old_v->'interns') + 1
     or (new_v - 'interns') <> (old_v - 'interns')
     or (select jsonb_agg(e order by o) from jsonb_array_elements(new_v->'interns') with ordinality t(e, o)
         where o <= jsonb_array_length(old_v->'interns')) <> old_v->'interns'
     or new_v->'interns'->-1->>'teams_email' <> 'monika.sm@karboncard.com' then
    raise exception 'check failed: team_members not as expected';
  end if;
end $$;

commit;

-- Rollback (puts the old value back, then removes the backup row):
-- update settings set value = (select value from settings where key = 'team_members_backup_2026_12_07') where key = 'team_members';
-- delete from settings where key = 'team_members_backup_2026_12_07';
