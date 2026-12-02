-- APPLIED 2 Dec 2026 on Supabase VA (approved in chat). Backup row: team_members_backup_2026_12_02. Rollback at the end.
-- Written 2 Dec 2026. Data change only, no schema change. Needs approval in chat before it is run on Supabase VA.
--
-- Effect: on their next Microsoft sign-in, each of these interns gets the Intern role and sees only the clients listed
-- for them in team_members (plus those clients' WhatsApp sub-groups). Paras (no email yet) and Nishi are unchanged.
-- Nothing else reads teams_email today.
--
-- Checked read-only on 2 Dec 2026: settings(key text primary key, value text not null, note text); team_members has
-- 8 interns with unique names; a dry run of step 2 adds exactly the 6 emails and changes nothing else.
-- Run the whole file in one go (one transaction).

begin;

-- 0. Stop unless the intern list is a non-empty array with unique names (else step 2 could wipe or mix entries).
do $$
declare v jsonb;
begin
  select value::jsonb into v from settings where key = 'team_members';
  if v is null or jsonb_typeof(v->'interns') is distinct from 'array' or jsonb_array_length(v->'interns') = 0 then
    raise exception 'team_members.interns is missing or empty: stopping';
  end if;
  if (select count(*) <> count(distinct i->>'name') from jsonb_array_elements(v->'interns') i) then
    raise exception 'team_members has two interns with the same name: stopping';
  end if;
end $$;

-- 1. Backup of the current value as its own row. A plain insert: if a backup with this key already exists the whole
--    file stops here, so a re-run can never keep a stale backup that the rollback would restore.
insert into settings (key, value, note)
select 'team_members_backup_2026_12_02', value, 'Backup before intern emails were added (rollback for 2026-12-02-intern-emails.sql)'
from settings where key = 'team_members';

-- 2. Add teams_email to the 6 interns, matched by name. Every other field and entry stays as it is.
update settings s
set value = (
  select jsonb_set(
           x.v,
           '{interns}',
           coalesce((
             select jsonb_agg(
                      case t.i->>'name'
                        when 'Smriti'  then t.i || jsonb_build_object('teams_email', 'smriti.vinay@karboncard.com')
                        when 'Radha'   then t.i || jsonb_build_object('teams_email', 'radha.c@karboncard.com')
                        when 'Praveen' then t.i || jsonb_build_object('teams_email', 'praveen.naidu@karboncard.com')
                        when 'Elina'   then t.i || jsonb_build_object('teams_email', 'elina.shaji@karboncard.com')
                        when 'Noorain' then t.i || jsonb_build_object('teams_email', 'noorain.fathima@karboncard.com')
                        when 'Sofiya'  then t.i || jsonb_build_object('teams_email', 'sofiya.d@karboncard.com')
                        else t.i
                      end
                      order by t.ord)
             from jsonb_array_elements(x.v->'interns') with ordinality as t(i, ord)
           ), x.v->'interns')
         )::text
  from (select s.value::jsonb as v) x
)
where s.key = 'team_members';

-- 3. Verify against the backup, inside the transaction: stop (and undo everything) unless exactly 6 interns gained an
--    email, nobody else changed, and every other key of the row is unchanged.
do $$
declare new_v jsonb; old_v jsonb; changed int; with_email int; same_lists boolean;
begin
  select value::jsonb into new_v from settings where key = 'team_members';
  select value::jsonb into old_v from settings where key = 'team_members_backup_2026_12_02';
  select count(*) into with_email from jsonb_array_elements(new_v->'interns') i where i ? 'teams_email' and i->>'teams_email' like '%@%';
  select count(*) into changed
    from jsonb_array_elements(new_v->'interns') n
    join jsonb_array_elements(old_v->'interns') o on o->>'name' = n->>'name'
    where (n - 'teams_email') is distinct from (o - 'teams_email');
  same_lists := (new_v - 'interns') = (old_v - 'interns')
    and jsonb_array_length(new_v->'interns') = jsonb_array_length(old_v->'interns');
  if with_email <> 6 or changed <> 0 or not same_lists then
    raise exception 'check failed: % interns with email, % entries changed otherwise, rest of row unchanged: %', with_email, changed, same_lists;
  end if;
end $$;

commit;

-- After commit, a look (no phone numbers in this row's intern entries):
-- select i->>'name' as name, i->>'teams_email' as email, jsonb_array_length(i->'client_ids') as clients
-- from settings, jsonb_array_elements(value::jsonb->'interns') i where key = 'team_members';

-- Rollback (puts the old value back, then removes the backup row):
-- update settings set value = (select value from settings where key = 'team_members_backup_2026_12_02') where key = 'team_members';
-- delete from settings where key = 'team_members_backup_2026_12_02';
