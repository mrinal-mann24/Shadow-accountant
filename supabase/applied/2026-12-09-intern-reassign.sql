-- Written and applied 9 Dec 2026 on Supabase VA, as asked in chat ("Change the Interns and update the database").
-- Data change only (settings.team_members), no schema change. Backup row: team_members_backup_2026_12_09.
-- Rollback at the end. Same pattern as 2026-12-07-monika-intern.sql. Run the whole file in one go.
--
-- New list from the team (9 Dec 2026):
--   Elina:   Navaekadhasi Enterprises, Leapmile Logistics, Interiors by Apricus Homes        (no change)
--   Noorain: Nyutech (Nyvu Technocrats), Ayurpet, Horizon Marketing, KRRD                     (Ayurpet, KRRD added; BTS removed)
--   Sofiya:  Leon Enterprises (Noel George), Sanjib (Tinydot / Ankur), BTS Enterprise, KRRD  (BTS, KRRD added; Ayurpet removed)
-- KRRD (with San Decor) is shared by Noorain and Sofiya; both get its Teams notes (lib/teams/routing.ts supports this).
-- Sub-groups (e.g. the Nyvu payment groups under Nyutech) follow their main group at sign-in; nothing stored for them.
-- Every other intern entry and the office_numbers key stay exactly as they are.

begin;

-- 0. Stop unless Noorain and Sofiya exist once each and all 7 clients are active main clients.
do $$
declare v jsonb; n int;
begin
  select value::jsonb into v from settings where key = 'team_members';
  if v is null or jsonb_typeof(v->'interns') is distinct from 'array' then
    raise exception 'team_members.interns is missing: stopping';
  end if;
  select count(*) into n from jsonb_array_elements(v->'interns') i where i->>'name' in ('Noorain', 'Sofiya');
  if n <> 2 then raise exception 'expected exactly one Noorain and one Sofiya, found %: stopping', n; end if;
  select count(*) into n from clients
   where client_id in ('236bd38f-b966-4c12-a89e-c20061d3d5e5', 'cadbae82-fe48-4707-a38f-956cbbceff19',
                       'dec2c56c-d101-4a85-9c98-c03cd9aafee1', 'e3cfbd31-4cbe-4372-8d66-61ad4ed75338',
                       '555ff5f9-e7fb-48dd-a21b-607d29b3e8f0', '36c326e4-3256-4a28-a04a-e37993bf311b',
                       '8c24bfbc-d108-4157-9646-9fbcc16ca35e')
     and status = 'Active' and parent_client_id is null;
  if n <> 7 then raise exception 'expected 7 active main clients, found %: stopping', n; end if;
end $$;

-- 1. Backup (a plain insert: stops the file if today's backup already exists).
insert into settings (key, value, note)
select 'team_members_backup_2026_12_09', value, 'Backup before Noorain and Sofiya were reassigned (rollback for 2026-12-09-intern-reassign.sql)'
from settings where key = 'team_members';

-- 2. Replace client_ids for Noorain and Sofiya only. Order of entries and every other field stay as they are.
update settings s
set value = (
  select jsonb_set(
           x.v,
           '{interns}',
           (select jsonb_agg(
                     case t.i->>'name'
                       when 'Noorain' then t.i || jsonb_build_object('client_ids', jsonb_build_array(
                         '236bd38f-b966-4c12-a89e-c20061d3d5e5',  -- Nyutech[Kiran]_AiA_2026 (Nyvu Technocrats)
                         'cadbae82-fe48-4707-a38f-956cbbceff19',  -- Ayurpet
                         'dec2c56c-d101-4a85-9c98-c03cd9aafee1',  -- Horizon Marketing
                         'e3cfbd31-4cbe-4372-8d66-61ad4ed75338')) -- KRRD (San Decor)
                       when 'Sofiya' then t.i || jsonb_build_object('client_ids', jsonb_build_array(
                         '555ff5f9-e7fb-48dd-a21b-607d29b3e8f0',  -- Leon Enterprises (Noel George)
                         '36c326e4-3256-4a28-a04a-e37993bf311b',  -- Sanjib (Tinydot, Ankur)
                         '8c24bfbc-d108-4157-9646-9fbcc16ca35e',  -- BTS Enterprise
                         'e3cfbd31-4cbe-4372-8d66-61ad4ed75338')) -- KRRD (San Decor)
                       else t.i
                     end
                     order by t.ord)
              from jsonb_array_elements(x.v->'interns') with ordinality as t(i, ord))
         )::text
  from (select s.value::jsonb as v) x
)
where s.key = 'team_members';

-- 3. Verify against the backup: same number of interns, only Noorain's and Sofiya's client_ids changed,
--    other keys unchanged.
do $$
declare new_v jsonb; old_v jsonb; n int;
begin
  select value::jsonb into new_v from settings where key = 'team_members';
  select value::jsonb into old_v from settings where key = 'team_members_backup_2026_12_09';
  if jsonb_array_length(new_v->'interns') <> jsonb_array_length(old_v->'interns')
     or (new_v - 'interns') <> (old_v - 'interns') then
    raise exception 'check failed: intern count or other keys changed';
  end if;
  select count(*) into n
    from jsonb_array_elements(new_v->'interns') with ordinality a(e, o)
    join jsonb_array_elements(old_v->'interns') with ordinality b(e, o) using (o)
   where (a.e - 'client_ids') <> (b.e - 'client_ids')
      or (a.e->'client_ids' <> b.e->'client_ids' and a.e->>'name' not in ('Noorain', 'Sofiya'));
  if n <> 0 then raise exception 'check failed: % other entries changed', n; end if;
end $$;

commit;

-- Rollback (puts the old value back, then removes the backup row):
-- update settings set value = (select value from settings where key = 'team_members_backup_2026_12_09') where key = 'team_members';
-- delete from settings where key = 'team_members_backup_2026_12_09';
