-- Ticket cleanup, 9 Dec 2026. APPLIED 9 Dec 2026 ~4 PM IST with approval in chat: 17 rows closed (Leapmile 0c278dae skipped by the guard).
-- Closes 18 open tickets that are already answered, need no reply, or are old with no follow-through.
-- Each row is guarded on its updated_at as checked on 9 Dec ~3 PM IST: if the council touched a ticket since
-- (new message), that row is skipped and stays open. A closed ticket reopens on its own if the council links a
-- new message to it (lib/council/job.ts 'reopen').
--
-- Group A, answered or no reply needed (SLA flag cleared: the team had replied, the reply was not linked):
--   b35176db Forelife     balance as of 9 Dec        team replied "sent in private text"
--   dc68f84f KRRD         billing/shipping details     team replied "please check now"
--   0c278dae Leapmile     Chandrakanth bank account    team replied, will pay once activated
--   968cf602 Nalin        update accounting data       client said "Done"
--   45317c16 Navaekadhasi GST place of business       GST portal confirmation, done
--   4b68dc77 Navaekadhasi Aligarh stock (info)         team noted
--   87222d97 Navaekadhasi Paytm login                  team updated the name
--   b36e338a Nyutech      CTRLS ledger                 team shared the files
--   8bc80e0b Piyush       suspense accounts            client sent statement, team acknowledged
--   fb5a7d91 Test group   bank statement               test data
-- Group B, older than 7 days, our side spoke last, nothing pending (SLA flag kept as history):
--   b44dc348 Root Botanie OTP note (1 message)
--   b1158344 Forelife     laptop payment authorisation
--   eb05217e KRRD         stock transfer rates
--   c8c7ee18 Leapmile     Q2 data (2 messages)
--   9273a3bc Wishtrailz   ITR acknowledgements shared
--   65654709 Nyutech      meeting status, answered
--   b225e91e Navaekadhasi Paytm chargeback, call done
--   74d239ec Piyush       sales data, replaced by the November documents ticket

begin;

with targets(id, seen_updated_at, clear_sla) as (values
  ('b35176db-7668-455e-90dc-07ecf619a824'::uuid, '2026-12-09 09:15:31.143+00'::timestamptz, true),
  ('dc68f84f-689c-4d6a-a56f-0d3990afc0bd'::uuid, '2026-12-07 07:30:32.01+00'::timestamptz,  true),
  ('0c278dae-676c-42fd-b17f-d1625c096ae6'::uuid, '2026-12-09 09:00:40.145+00'::timestamptz, true),
  ('968cf602-a59a-4ecf-a069-97c3d4e6108c'::uuid, '2026-12-04 08:46:02.284+00'::timestamptz, true),
  ('45317c16-3719-4e7a-b160-7859686e29dc'::uuid, '2026-12-02 12:15:51.934+00'::timestamptz, true),
  ('4b68dc77-defa-4c9d-ae7b-1134eb1228da'::uuid, '2026-12-06 06:00:37.744+00'::timestamptz, true),
  ('87222d97-5c5d-4f03-bf6b-971659d6cb10'::uuid, '2026-12-02 12:01:04.902+00'::timestamptz, true),
  ('b36e338a-86cd-4c3d-9d23-fb1b7f3d7042'::uuid, '2026-12-04 05:02:14.36342+00'::timestamptz, true),
  ('8bc80e0b-3a9b-49da-bc6a-72e06cde6959'::uuid, '2026-12-04 07:15:43.625+00'::timestamptz, true),
  ('fb5a7d91-1deb-4b08-aaa3-4d9a1f9c8ac2'::uuid, '2026-12-07 04:45:37.307+00'::timestamptz, true),
  ('b44dc348-cb0b-4a54-a90a-7cf462d0c8f9'::uuid, '2026-11-24 05:16:06.758083+00'::timestamptz, false),
  ('b1158344-7ba9-46c3-84f1-0537cedc2102'::uuid, '2026-11-25 23:17:29.268+00'::timestamptz, false),
  ('eb05217e-d8d5-49f2-acb5-1da29a142b53'::uuid, '2026-11-26 11:15:45.108+00'::timestamptz, false),
  ('c8c7ee18-0423-41ef-bba2-71beb15969f0'::uuid, '2026-11-27 09:46:45.045+00'::timestamptz, false),
  ('9273a3bc-c3a7-4f9c-9cad-b96fdbd1a480'::uuid, '2026-12-01 04:45:38.131+00'::timestamptz, false),
  ('65654709-b9d0-4f9e-af7b-161bb8a0834c'::uuid, '2026-12-01 05:47:02.432+00'::timestamptz, false),
  ('b225e91e-21f3-4cfb-a60c-6634c15e6117'::uuid, '2026-12-01 11:01:33.445+00'::timestamptz, false),
  ('74d239ec-999e-41c6-882a-8e9def0a8ced'::uuid, '2026-12-01 05:45:42.497+00'::timestamptz, false)
)
update conversations c
   set status = 'closed',
       closed_at = now(),
       sla_breached = case when t.clear_sla then false else c.sla_breached end,
       updated_at = now()
  from targets t
 where c.id = t.id
   and c.status = 'open'
   and c.updated_at = t.seen_updated_at
returning c.id, c.status, c.sla_breached;

commit;

-- Rollback (puts back exactly what was there before; only touches rows still closed). The forward run must return
-- exactly 18 rows; a lower count means a ticket got a new message first and was rightly skipped.
-- begin;
-- update conversations set status = 'open', closed_at = null, sla_breached = true,  updated_at = '2026-12-09 09:15:31.143+00'   where id = 'b35176db-7668-455e-90dc-07ecf619a824' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, sla_breached = true,  updated_at = '2026-12-07 07:30:32.01+00'    where id = 'dc68f84f-689c-4d6a-a56f-0d3990afc0bd' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, sla_breached = true,  updated_at = '2026-12-09 09:00:40.145+00'   where id = '0c278dae-676c-42fd-b17f-d1625c096ae6' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, sla_breached = true,  updated_at = '2026-12-04 08:46:02.284+00'   where id = '968cf602-a59a-4ecf-a069-97c3d4e6108c' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, sla_breached = true,  updated_at = '2026-12-02 12:15:51.934+00'   where id = '45317c16-3719-4e7a-b160-7859686e29dc' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, sla_breached = true,  updated_at = '2026-12-06 06:00:37.744+00'   where id = '4b68dc77-defa-4c9d-ae7b-1134eb1228da' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, sla_breached = false, updated_at = '2026-12-02 12:01:04.902+00'   where id = '87222d97-5c5d-4f03-bf6b-971659d6cb10' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, sla_breached = false, updated_at = '2026-12-04 05:02:14.36342+00' where id = 'b36e338a-86cd-4c3d-9d23-fb1b7f3d7042' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, sla_breached = false, updated_at = '2026-12-04 07:15:43.625+00'   where id = '8bc80e0b-3a9b-49da-bc6a-72e06cde6959' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, sla_breached = true,  updated_at = '2026-12-07 04:45:37.307+00'   where id = 'fb5a7d91-1deb-4b08-aaa3-4d9a1f9c8ac2' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, updated_at = '2026-11-24 05:16:06.758083+00' where id = 'b44dc348-cb0b-4a54-a90a-7cf462d0c8f9' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, updated_at = '2026-11-25 23:17:29.268+00'    where id = 'b1158344-7ba9-46c3-84f1-0537cedc2102' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, updated_at = '2026-11-26 11:15:45.108+00'    where id = 'eb05217e-d8d5-49f2-acb5-1da29a142b53' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, updated_at = '2026-11-27 09:46:45.045+00'    where id = 'c8c7ee18-0423-41ef-bba2-71beb15969f0' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, updated_at = '2026-12-01 04:45:38.131+00'    where id = '9273a3bc-c3a7-4f9c-9cad-b96fdbd1a480' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, updated_at = '2026-12-01 05:47:02.432+00'    where id = '65654709-b9d0-4f9e-af7b-161bb8a0834c' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, updated_at = '2026-12-01 11:01:33.445+00'    where id = 'b225e91e-21f3-4cfb-a60c-6634c15e6117' and status = 'closed';
-- update conversations set status = 'open', closed_at = null, updated_at = '2026-12-01 05:45:42.497+00'    where id = '74d239ec-999e-41c6-882a-8e9def0a8ced' and status = 'closed';
-- commit;
