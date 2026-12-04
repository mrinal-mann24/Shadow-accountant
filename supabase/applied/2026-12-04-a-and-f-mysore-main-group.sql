-- APPLIED 4 Dec 2026 on Supabase VA (approved in chat). Both A and F groups verified council_enabled = true. Rollback at the end.
-- The scoring fix in lib/scoring/main-group.ts must be deployed before the next health-score run (07:00 IST).
-- Written 4 Dec 2026. Data change only (clients.council_enabled), no schema change. Needs approval in chat before it
-- is run on Supabase VA.
--
-- Rule change (Mrinal, 4 Dec 2026): A and F Enterprises has two main groups. The "(MY) Asif <> Virtual Accounting
-- Mysore" group (client "A and F - Mysore") is a main group too, so it gets tickets, Teams cards and follow-ups again.
-- It was switched off on 3 Dec by 2026-12-03-main-groups-only.sql. The parent group stays on.
--
-- Checked read-only on 4 Dec 2026: the Mysore group is Active, same accountant as the parent, 165 messages in 30 days,
-- council_enabled = false. Its one ticket ("Mysore related data shared by client", 26 Nov) was closed by the 3 Dec sweep
-- and is NOT reopened here. A and F is not in the Touches trial, so no automatic replies start.
--
-- Run only after the health-score fix in lib/scoring/main-group.ts is deployed: with the old rule, a sub-group with the
-- council on hides its parent from the daily health score (that rule was written for Leapmile).

begin;

update clients
set council_enabled = true
where client_id = 'a03c69c1-f984-4ea9-809d-db2133d678cf'
  and parent_client_id = '3101eaf0-077e-4e31-aa42-4e2a2cc2024d'
  and council_enabled = false;

-- Check: both A and F groups are on (expect 2).
do $$
declare n int;
begin
  select count(*) into n from clients
  where client_id in ('a03c69c1-f984-4ea9-809d-db2133d678cf', '3101eaf0-077e-4e31-aa42-4e2a2cc2024d')
    and council_enabled = true;
  if n <> 2 then raise exception 'expected both A and F groups on, found %: stopping', n; end if;
end $$;

commit;

-- Rollback:
-- update clients set council_enabled = false where client_id = 'a03c69c1-f984-4ea9-809d-db2133d678cf';
