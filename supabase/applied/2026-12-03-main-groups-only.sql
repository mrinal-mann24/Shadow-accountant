-- APPLIED 3 Dec 2026 on Supabase VA (approved in chat). Raise tickets only for each client's MAIN WhatsApp group.
-- Data change only (clients.council_enabled), no schema change. Needs approval in chat before it is run on Supabase VA.
--
-- Rule (Mrinal, 3 Dec 2026): the ticket council works only on the main group of a client. Sub-groups (store groups,
-- expense groups, payment groups) are still collected by va-bot (messages and files to SharePoint), but get no tickets,
-- no ticket or file cards in Teams, no follow-ups and no automatic replies.
-- Main group = the parent client, except Leapmile, whose main group is "Leapmile - Korefi - Accounting Group" (a
-- sub-group in Shadow); the Leapmile parent group is silent (2 messages in 30 days).
-- clients.council_enabled defaults to false, so sub-groups added later stay off.
--
-- Effect: 37 sub-groups switched off (A and F 1, Ayurpet 1, Horizon 5, Navekadashi 13, Nirved 1, Nyutech 16) plus the
-- Leapmile parent group (38 rows). The Leapmile Accounting Group stays on. Tickets already open in these groups are
-- NOT changed here.

begin;

-- 1. Every sub-group off, except the Leapmile Accounting Group.
update clients
set council_enabled = false
where parent_client_id is not null
  and council_enabled = true
  and client_id <> 'c6fc0fef-f605-4be8-81ae-07a21525e81c';

-- 2. Leapmile: the parent group off (its main group is the Accounting Group above, which stays on).
update clients
set council_enabled = false
where client_id = '844dc52c-76ef-4bc9-a9bd-1c170643abf2'
  and council_enabled = true;

-- 3. Check: in every family with sub-groups, exactly one group is on (expect no rows).
select coalesce(c.parent_client_id, c.client_id) as family_root,
       count(*) filter (where c.council_enabled) as groups_on
from clients c
where exists (select 1 from clients k where k.parent_client_id = coalesce(c.parent_client_id, c.client_id))
group by 1
having count(*) filter (where c.council_enabled) <> 1;

commit;

-- Rollback: switch the same groups back on.
-- update clients set council_enabled = true
-- where (parent_client_id is not null and client_id <> 'c6fc0fef-f605-4be8-81ae-07a21525e81c')
--    or client_id = '844dc52c-76ef-4bc9-a9bd-1c170643abf2';
-- (Before 3 Dec 2026 every client in these 7 families had council_enabled = true.)

-- ALSO APPLIED 3 Dec 2026 (approved in chat): the 137 tickets that were open in the groups switched off above were
-- closed (status 'closed', closed_at now). Their previous state is saved in settings
-- 'tickets_closed_subgroups_2026_12_03' (JSON array of {id, status, closed_at, updated_at}).
-- Rollback for the tickets:
-- update conversations cv set status = b.status, closed_at = (b.closed_at)::timestamptz, updated_at = (b.updated_at)::timestamptz
-- from (select x->>'id' as id, x->>'status' as status, x->>'closed_at' as closed_at, x->>'updated_at' as updated_at
--       from settings s, jsonb_array_elements(s.value::jsonb) x where s.key = 'tickets_closed_subgroups_2026_12_03') b
-- where cv.id::text = b.id;

-- ALSO APPLIED 3 Dec 2026 (approved in chat): the 3 follow-ups still open on groups without tickets (all repeat asks in
-- Horizon sub-groups) were cancelled (resolved_by 'system: main groups only'). Ids saved in settings
-- 'followups_cancelled_subgroups_2026_12_03'. Rollback:
-- update follow_ups set status = 'open', resolved_at = null, resolved_by = null
-- where id::text in (select jsonb_array_elements_text(value::jsonb) from settings where key = 'followups_cancelled_subgroups_2026_12_03');
