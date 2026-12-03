-- Applied 3 Dec 2026, 12:20 IST (06:50:51 UTC), approved by Mrinal in chat ("Yes, start trial").
-- Starts the Touches V1 trial (TOUCHES_MODE=shadow) for the 5 pilot main groups. Spec: specs/touches-v1.md.
-- Only client messages after enabledAt can get a touch.

insert into settings (key, value, note)
values ('touches_enabled',
  jsonb_build_object(
    'clientIds', jsonb_build_array(
      'cadbae82-fe48-4707-a38f-956cbbceff19',  -- Ayurpet
      '905a9bb9-2b88-4ded-b6ab-225adeb0fd70',  -- Navaekadhasi Enterprises
      '5caeacb1-a4d6-4247-917d-ec74eeea007d',  -- Nalin (Ragnayor)
      'cf20dec5-4b92-46b5-b429-42872bae478b',  -- Down The Rabbit Hole
      '04f6ed2f-63d1-4893-9997-1702afb1e98d'), -- Piyush (Healthy Chef)
    'enabledAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))::text,
  'Touches V1 pilot: 5 main groups (Ayurpet, Navaekadhasi, Nalin, Down The Rabbit Hole, Piyush). Rollback: delete this row.')
on conflict (key) do update set value = excluded.value, note = excluded.note;

-- Rollback (stops all touches within a minute, no redeploy):
-- delete from settings where key = 'touches_enabled';
