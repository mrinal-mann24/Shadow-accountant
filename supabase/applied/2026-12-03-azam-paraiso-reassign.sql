  -- APPLIED 3 Dec 2026 on Supabase VA (approved in chat). Backup rows: team_members_backup_2026_12_03b, azam_move_backup_2026_12_03. Rollback at the end.
  -- Written 3 Dec 2026. Data change only, no schema change. Needs approval in chat before it is run on Supabase VA.
  --
  -- Asked in chat: "Put paraiso under Praveen and Azam under Nishi and Prathibha, Praveen is not working under Azam now".
  -- Prathiba is a senior accountant (vas), so the user chose: move Azam's senior accountant from Puneeth to Prathiba.
  --
  -- Effect:
  --   1. Praveen (intern): loses Azam <> AIA, gains PARAISO INFRA AND HOSPITALITY (0 sub-groups). Keeps Wander Cafe and
  --      Amore Jayanagar. His senior stays Puneeth.
  --   2. Nishi (intern): still only Azam <> AIA. Her senior changes from Puneeth to Prathiba.
  --   3. Azam <> AIA: clients.va_id and assigned_va move from Puneeth Kumar to Prathiba. Prathiba sees it on her next
  --      page load, Puneeth no longer does.
  --   4. Azam's 2 open tickets move to Prathiba, so their Teams cards go to her. The 3 closed tickets keep Puneeth (history).
  -- Not changed: vas.client_count (only an insert trigger ever writes it, no screen reads it).
  --
  -- Checked read-only on 3 Dec 2026: Paraiso client_id 7ba6ed2a-..., senior Shruti Nair. Azam client_id a7f4497d-...,
  -- 0 sub-groups. Prathiba va_id a4b4c18e-..., active, signed in with Microsoft on 2 Dec. Scope for seniors is
  -- clients.va_id (lib/data/scope.ts); ticket cards route by conversations.va_id (lib/teams/notify.ts).
  -- Backup rows: team_members_backup_2026_12_03b and azam_move_backup_2026_12_03 (settings). Run the whole file at once.
  
  begin;
  
  -- 0. Stop unless the data still looks as checked.
  do $$
  declare v jsonb; n int;
  begin
    select value::jsonb into v from settings where key = 'team_members';
    if v is null or jsonb_typeof(v->'interns') is distinct from 'array' then
      raise exception 'team_members.interns is missing: stopping';
    end if;
    select count(*) into n from jsonb_array_elements(v->'interns') i
      where i->>'name' = 'Praveen' and i->'client_ids' ? 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb'
        and not (i->'client_ids' ? '7ba6ed2a-3201-4a5c-a427-6503d34cd486');
    if n <> 1 then raise exception 'expected one Praveen on Azam and not on Paraiso, found %: stopping', n; end if;
    select count(*) into n from jsonb_array_elements(v->'interns') i where i->>'name' = 'Nishi';
    if n <> 1 then raise exception 'expected one Nishi, found %: stopping', n; end if;
    if not exists (select 1 from clients where client_id = 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb'
                   and va_id = '5344fa0b-bf8a-438a-a5f9-288918d1efcf') then
      raise exception 'Azam is no longer with Puneeth: stopping';
    end if;
    if not exists (select 1 from clients where client_id = '7ba6ed2a-3201-4a5c-a427-6503d34cd486') then
      raise exception 'Paraiso not found: stopping';
    end if;
    if not exists (select 1 from vas where va_id = 'a4b4c18e-180b-4122-985d-4caf2b201d77' and status = 'active') then
      raise exception 'Prathiba not found or not active: stopping';
    end if;
  end $$;
  
  -- 1. Backups (plain inserts: the file stops if either key already exists).
  insert into settings (key, value, note)
  select 'team_members_backup_2026_12_03b', value, 'Backup before Azam / Paraiso reassignment (rollback for 2026-12-03-azam-paraiso-reassign.sql)'
  from settings where key = 'team_members';
  
  insert into settings (key, value, note)
  select 'azam_move_backup_2026_12_03',
         jsonb_build_object(
           'client', (select jsonb_build_object('client_id', client_id, 'va_id', va_id, 'assigned_va', assigned_va)
                      from clients where client_id = 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb'),
           'open_tickets', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'va_id', va_id)), '[]'::jsonb)
                            from conversations where client_id = 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb' and status = 'open')
         )::text,
         'Backup of Azam owner and open ticket owners before the move to Prathiba (rollback for 2026-12-03-azam-paraiso-reassign.sql)';
  
  -- 2. Interns: Praveen swaps Azam for Paraiso, Nishi's senior becomes Prathiba. Everything else stays as it is.
  update settings s
  set value = (
    select jsonb_set(
             x.v,
             '{interns}',
             (select jsonb_agg(
                       case
                         when t.i->>'name' = 'Praveen' then jsonb_set(t.i, '{client_ids}',
                           (select coalesce(jsonb_agg(c), '[]'::jsonb)
                              from jsonb_array_elements(t.i->'client_ids') c
                             where c #>> '{}' <> 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb')
                           || '["7ba6ed2a-3201-4a5c-a427-6503d34cd486"]'::jsonb)
                         when t.i->>'name' = 'Nishi' then t.i || '{"senior_va_id": "a4b4c18e-180b-4122-985d-4caf2b201d77"}'::jsonb
                         else t.i end
                       order by t.ord)
              from jsonb_array_elements(x.v->'interns') with ordinality as t(i, ord))
           )::text
    from (select s.value::jsonb as v) x
  )
  where s.key = 'team_members';
  
  -- 3. Azam's senior accountant: Puneeth -> Prathiba.
  update clients
  set va_id = 'a4b4c18e-180b-4122-985d-4caf2b201d77', assigned_va = 'Prathiba'
  where client_id = 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb';
  
  -- 4. Azam's open tickets follow the client.
  update conversations
  set va_id = 'a4b4c18e-180b-4122-985d-4caf2b201d77', updated_at = now()
  where client_id = 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb' and status = 'open';
  
  -- 5. Verify: only Praveen and Nishi changed, as intended; Azam and its open tickets are with Prathiba.
  do $$
  declare new_v jsonb; old_v jsonb; changed int; p jsonb; n jsonb; left_open int;
  begin
    select value::jsonb into new_v from settings where key = 'team_members';
    select value::jsonb into old_v from settings where key = 'team_members_backup_2026_12_03b';
    select count(*) into changed
      from jsonb_array_elements(new_v->'interns') a
      join jsonb_array_elements(old_v->'interns') b on b->>'name' = a->>'name'
     where a is distinct from b;
    select i into p from jsonb_array_elements(new_v->'interns') i where i->>'name' = 'Praveen';
    select i into n from jsonb_array_elements(new_v->'interns') i where i->>'name' = 'Nishi';
    select count(*) into left_open from conversations
     where client_id = 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb' and status = 'open'
       and va_id is distinct from 'a4b4c18e-180b-4122-985d-4caf2b201d77';
    if changed <> 2
       or (new_v - 'interns') <> (old_v - 'interns')
       or jsonb_array_length(new_v->'interns') <> jsonb_array_length(old_v->'interns')
       or p->'client_ids' ? 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb'
       or not (p->'client_ids' ? '7ba6ed2a-3201-4a5c-a427-6503d34cd486')
       or jsonb_array_length(p->'client_ids') <> 3
       or n->>'senior_va_id' <> 'a4b4c18e-180b-4122-985d-4caf2b201d77'
       or n->'client_ids' <> '["a7f4497d-9ba7-4bf4-95b0-73ce254db0cb"]'::jsonb
       or not exists (select 1 from clients where client_id = 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb'
                      and va_id = 'a4b4c18e-180b-4122-985d-4caf2b201d77')
       or left_open <> 0 then
      raise exception 'check failed: % interns changed, Praveen %, Nishi %, open tickets not moved %', changed, p, n, left_open;
    end if;
  end $$;
  
  commit;
  
  -- Rollback (run together):
  -- begin;
  -- update settings set value = (select value from settings where key = 'team_members_backup_2026_12_03b') where key = 'team_members';
  -- update clients c set va_id = (b.v->'client'->>'va_id')::uuid, assigned_va = b.v->'client'->>'assigned_va'
  --   from (select value::jsonb as v from settings where key = 'azam_move_backup_2026_12_03') b
  --   where c.client_id = 'a7f4497d-9ba7-4bf4-95b0-73ce254db0cb';
  -- update conversations x set va_id = (t->>'va_id')::uuid
  --   from (select value::jsonb as v from settings where key = 'azam_move_backup_2026_12_03') b,
  --        jsonb_array_elements(b.v->'open_tickets') t
  --   where x.id = (t->>'id')::uuid;
  -- delete from settings where key in ('team_members_backup_2026_12_03b', 'azam_move_backup_2026_12_03');
  -- commit;
