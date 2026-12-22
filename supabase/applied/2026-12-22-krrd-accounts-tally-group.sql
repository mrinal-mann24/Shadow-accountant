-- APPLIED 22 Dec 2026 on Supabase VA (approved in chat: "add it"). Linked the WhatsApp group "Accounts | Tally | KRRD" (10 members) as a sub-group of KRRD.
-- New row: client_id 519761c6-bd24-42e9-8b02-08a5f8ef1f8d. Checked after: KRRD has 3 sub-groups, all council_enabled = false.
-- Run the whole file in one go (one transaction).
--
-- Same pattern as the 10 Dec 2026 KRRD links (Data Sharing - KRRD, DATA Sharing - SAN DECOR): sub-group, tickets off
-- (council_enabled = false, main groups only rule of 3 Dec 2026), same owner and status as KRRD.
-- va-bot then collects its messages and files under KRRD; no tickets, follow-ups or automatic replies in this group.
--
-- Checked read-only on 22 Dec 2026: KRRD e3cfbd31-4cbe-4372-8d66-61ad4ed75338 (main group 120363431375892494,
-- owner Harshit Jain) has 2 sub-groups; no clients row is named like "Tally"; client_messages has 0 unmatched groups.
--
-- Group id 120363400760943612 found in Periskope on the Virtual Accounting number (owner is the KRRD client contact).

begin;

-- 0. Stop unless KRRD is as checked, the id is filled in and unused.
do $$
declare n int;
begin
  if '120363400760943612' !~ '^[0-9]{15,20}$' then raise exception 'group id not filled in: stopping'; end if;
  select count(*) into n from clients
  where client_id = 'e3cfbd31-4cbe-4372-8d66-61ad4ed75338' and whatsapp_group_id = '120363431375892494';
  if n <> 1 then raise exception 'KRRD not as checked: stopping'; end if;
  select count(*) into n from clients where replace(coalesce(whatsapp_group_id, ''), '@g.us', '') = '120363400760943612';
  if n <> 0 then raise exception 'group id already linked: stopping'; end if;
end $$;

-- 1. The sub-group, tickets off, same owner and status as KRRD.
insert into clients (client_name, whatsapp_group_id, whatsapp_group_name, parent_client_id, va_id, assigned_va, status, council_enabled)
select 'Accounts | Tally | KRRD', '120363400760943612', 'Accounts | Tally | KRRD', p.client_id, p.va_id, p.assigned_va, p.status, false
from clients p
where p.client_id = 'e3cfbd31-4cbe-4372-8d66-61ad4ed75338';
-- expect: INSERT 0 1

-- 2. Check: KRRD now has 3 sub-groups, all with tickets off.
select client_name, council_enabled from clients
where parent_client_id = 'e3cfbd31-4cbe-4372-8d66-61ad4ed75338' order by created_at;

commit;

-- Rollback (before va-bot has saved messages to this row; after that, tell the engineer first):
-- delete from clients where client_name = 'Accounts | Tally | KRRD' and parent_client_id = 'e3cfbd31-4cbe-4372-8d66-61ad4ed75338';
