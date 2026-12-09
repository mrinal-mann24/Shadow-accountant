-- APPLIED 9 Dec 2026 with approval in chat: 34 rows changed (22 done, 12 cancelled).
-- Follow-ups cleanup, 9 Dec 2026
--
-- Closes OPEN or MISSED follow_ups that are not real pending work as of 9 Dec 2026.
-- Every row was checked against client_messages (and document_uploads) after the ask.
-- Only rows with clear evidence are included. Anything doubtful is listed under "Left open".
--
-- Count before (open + missed): 111 (84 open, 27 missed), checked 9 Dec 2026.
-- Rows in this script:          34 (22 open, 12 missed).
-- Count after (expected):       77 (62 open, 15 missed).
--
-- Guard: each row only changes if its status, resolved_at and resolved_by still match what
-- was seen today. Open rows: status 'open', resolved_at null, resolved_by null.
-- Missed rows: status 'missed', resolved_at as seen, resolved_by 'ai'.
-- If an accountant already closed a row, it is skipped (returning shows fewer rows).
--
-- ALREADY DONE (status 'done', resolved_by 'cleanup-2026-12-09: already done')  22 rows
--   1867e27e A and F Enterprises   HDFC statement 23 to 30 Nov       client sent Nov HDFC statement 7 Dec 06:29
--   046513a2 Down The Rabbit Hole  update on TDS payment (missed)    team followed up 4 Dec 08:41, TDS paid 7 Dec
--   bd86bb18 Down The Rabbit Hole  November month data               client "Sales data uploaded" 3 Dec 11:07 (bank, purchases tracked separately)
--   03853582 KRRD                  account IL SA Bill 156 (missed)   payment for Bill 156 uploaded 2 Dec 05:51
--   02940c6b KRRD                  bank re-registration (missed)     request raised, team asked for code 4 Dec 12:20
--   1067a93a KRRD                  upload invoice copy (missed)      team: already uploaded in Misc sheet, 7 Dec 07:38
--   09d84442 Leapmile              add vendor bank account (missed)  beneficiary already added (4 Dec 08:27)
--   8fdd3986 Leapmile              create TDS challans (missed)      two challans created, sent for approval 4 Dec 12:56
--   28044eff Leon Enterprises      connect for GSTR1 OTP             GSTR-1 filed 8 Dec 04:43
--   98a5945e Nalin                 QR code for payment (missed)      QR sent 4 Dec 08:39, client "Done"
--   d9aac4c5 Navaekadhasi          fresh Aadhaar picture             image sent 2 Dec 09:31, name updated 12:01
--   d5827a17 Nirved Medicals       update recon Excel (missed)       recon status Excel shared 29 Nov 11:40
--   7c61ad00 Nirved Medicals       send Tally backup (missed)        backup zip shared 30 Nov 09:00, mailed 16:00
--   d3ad60ac Nirved Medicals       GSTR-2B recon details             client "Email sent" 4 Dec 16:57
--   73ded2fd Nirved Medicals       November purchase bills           client 7 Dec 12:46: last month purchases recorded
--   336d6e29 Prem Sah              Tally backup file                 zip shared 7 Dec 12:47, 3 min after the ask
--   4897af39 Prem Sah              audited backup for verification   same Tally backup zip, 7 Dec 12:47
--   f263d7c5 Sanjib                share Tally data (missed)         team shared both Tally backups 8 Dec 10:17
--   5bace549 Sanjib                Tinidots cash register            client "No transaction" 8 Dec 05:38, sheet link 05:40
--   3d3677b8 Sanjib                cash register Excel, Trust        client shared cash register sheet link 8 Dec 05:40, access "Done" 05:44
--   04f14446 Sanjib                cash register Excel, Tinidots     same sheet link and access, 8 Dec 05:40 to 05:44
--   d988f9da Sverve Commercials    invoices for November             client: invoices already on Drive, 3 Dec 06:17
--
-- DUPLICATE (status 'cancelled', resolved_by 'cleanup-2026-12-09: duplicate of <id>')  8 rows
--   a225a75d AJ Metalware          car loan statement                duplicate of 45f21e54 (open)
--   d8ad4a6c Ayurpet               purchase bills on Drive           duplicate of 14c90280 (open)
--   81b83eba Ayurpet               purchase invoices                 duplicate of 14c90280 (open)
--   e7a72d6b Azam                  amount and qty breakup            duplicate of 53116f50 (open)
--   b3f238b0 Apricus               GST portal login                  duplicate of 311316f5 (open)
--   64617c6a KRRD                  ITR if filed                      duplicate of 62aa941a (open)
--   166da3f2 Leapmile              TDS challans (missed)             duplicate of 8fdd3986 (done above)
--   40d6d83c Prem Sah              detailed financials FY 2025-26    duplicate of 2fb7cd4d (open, older)
--
-- NOT A CLIENT ASK (status 'cancelled', resolved_by 'cleanup-2026-12-09: not a client ask')  3 rows
--   7908bffc Azam                  lot bifurcation invoices          our action from 1 Dec meeting notes, lot list shared 2 Dec
--   7ee73bdc Azam                  missing purchase bills from Drive our action from meeting notes, per-year asks stay open
--   f00b0e82 KRRD                  Dev Logistics 1,820 upload (missed) plan cancelled: client pays directly (4 Dec 16:34)
--
-- TEST CLIENT (status 'cancelled', resolved_by 'cleanup-2026-12-09: test client')  1 row
--   a56ec525 Test client ffe4fb80  bank statement for November       test client, not real work
--
-- Left open (unsure, not in this script):
--   Azam a21f0ed3          8-year bank statements; Drive link note is ambiguous
--   AJ ac659ff1            conditional "if any"
--   Nalin b6014fb6         meeting link
--   Navaekadhasi acbb2fa0  Rampur rent ledger
--   Ayurpet 908076b7, 6d64c898, a2c07522, c1895a79  meeting promises, no clear delivery
--   Leapmile 3b5d4981 (Monday backups), ddba27db (TVS tax invoice)
--   Apricus 3b14d3b6
--   Nirved 1058fb30        reconcile shared ledgers, only partly done
--   Nirved cdc049b6        "File GSTR-1 return", may duplicate aef99ce8 or a2497923, entity unclear
--   Nirved 7a854de2
--   Piyush 383d7025        updated sales data; Nov files came 4 Dec but not clearly sales data
--   Piyush 56028d03, e69a5a67  Udaan and Ecofy ledgers; 8 Dec files do not name them clearly
--   Sanjib f01dd9b3, 93142ae2, 124a8b6d, ab085b25  salary registers; client said "Sent" 30 Nov 11:29 but no file seen
--   Sanjib bcdfa2f9        expense register; ask was about the I&E the team prepared, unclear
--   Nyutech 649fe8da       add requested folders (missed); no confirmation seen
--   Sverve 9389928f        accept Razorpay invite (our promise); acceptance not confirmed
--   Nyutech cd08220e       e-invoices before quarterly GSTR-1 (missed); real work, due later in the quarter
--
-- Apply only after approval. Run the whole block in one transaction.

begin;

with targets(id, seen_status, seen_resolved_at, seen_resolved_by, new_status, reason) as (values
  -- already done
  ('1867e27e-347f-453b-9490-804df4784ea8'::uuid, 'open',   null::timestamptz,                     null::text, 'done', 'cleanup-2026-12-09: already done'),
  ('046513a2-635b-4392-a1a6-db49f17a4446'::uuid, 'missed', '2026-12-04 07:05:34.138+00'::timestamptz, 'ai',    'done', 'cleanup-2026-12-09: already done'),
  ('bd86bb18-a35a-47a6-9981-6daf64fb146d'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('03853582-a893-4bdf-868c-4c47f16b46bd'::uuid, 'missed', '2026-12-02 13:35:34.198+00',          'ai',       'done', 'cleanup-2026-12-09: already done'),
  ('02940c6b-30e9-4bf0-a519-2f20de614d63'::uuid, 'missed', '2026-12-05 13:35:34.472+00',          'ai',       'done', 'cleanup-2026-12-09: already done'),
  ('1067a93a-8b54-42cb-bd2f-64a1e3872ea7'::uuid, 'missed', '2026-12-07 13:35:34.169+00',          'ai',       'done', 'cleanup-2026-12-09: already done'),
  ('09d84442-52ff-42a0-b5ff-8292c80857c8'::uuid, 'missed', '2026-12-07 13:35:34.169+00',          'ai',       'done', 'cleanup-2026-12-09: already done'),
  ('8fdd3986-af70-4c81-8d4e-f3295b1d1fd5'::uuid, 'missed', '2026-12-07 13:35:34.169+00',          'ai',       'done', 'cleanup-2026-12-09: already done'),
  ('28044eff-324c-4677-aed0-499195a93f84'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('98a5945e-bf3f-4e83-b6c1-bc3017319d03'::uuid, 'missed', '2026-12-07 13:35:34.169+00',          'ai',       'done', 'cleanup-2026-12-09: already done'),
  ('d9aac4c5-5391-4574-9608-3d4e6f5fa210'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('d5827a17-a248-4029-b7c4-9672ce183006'::uuid, 'missed', '2026-12-01 13:35:34.158+00',          'ai',       'done', 'cleanup-2026-12-09: already done'),
  ('7c61ad00-ccb1-4445-b00e-ca427fb5d596'::uuid, 'missed', '2026-12-02 13:35:34.198+00',          'ai',       'done', 'cleanup-2026-12-09: already done'),
  ('d3ad60ac-456a-47dc-8d22-db9e25156cba'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('73ded2fd-4b0b-4bae-aa92-466fc84b7d31'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('336d6e29-10b1-444a-ade7-5ddc5062b25c'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('4897af39-2d4b-4093-9b19-7de770494216'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('f263d7c5-5ddd-46ea-8409-ca7ace3d3d5f'::uuid, 'missed', '2026-12-08 13:35:34.206+00',          'ai',       'done', 'cleanup-2026-12-09: already done'),
  ('5bace549-ea14-4d10-9a18-8d6fc44d9100'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('3d3677b8-b4d1-4150-a185-78c69e31a7fe'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('04f14446-1b3f-47d9-be2e-85b73dd3eaf8'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  ('d988f9da-50af-4f4a-b328-b7fe4e4b3778'::uuid, 'open',   null,                                  null,       'done', 'cleanup-2026-12-09: already done'),
  -- duplicates
  ('a225a75d-de57-4729-926c-2e4dd26f41a2'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: duplicate of 45f21e54'),
  ('d8ad4a6c-8eaf-4848-8fac-8b09dcb83b43'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: duplicate of 14c90280'),
  ('81b83eba-e259-43b4-aeea-d7e0930c8aef'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: duplicate of 14c90280'),
  ('e7a72d6b-ce42-4b70-acb2-4cbb1030a541'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: duplicate of 53116f50'),
  ('b3f238b0-4b43-4c46-a45d-4d4087236c72'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: duplicate of 311316f5'),
  ('64617c6a-79b1-409a-a24e-ee115a640d32'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: duplicate of 62aa941a'),
  ('166da3f2-d884-4456-8d00-2f0642715d13'::uuid, 'missed', '2026-12-07 13:35:34.169+00',          'ai',       'cancelled', 'cleanup-2026-12-09: duplicate of 8fdd3986'),
  ('40d6d83c-5242-443a-b131-71390f2645f6'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: duplicate of 2fb7cd4d'),
  -- not a client ask
  ('7908bffc-bcf7-4b03-91d1-0f5509b44ef2'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: not a client ask'),
  ('7ee73bdc-8088-4bc2-b8cb-1a563e01bad4'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: not a client ask'),
  ('f00b0e82-742d-41fb-a930-5dc66272f3c9'::uuid, 'missed', '2026-12-04 13:35:34.392+00',          'ai',       'cancelled', 'cleanup-2026-12-09: not a client ask'),
  -- test client
  ('a56ec525-a238-4461-ac3a-5c9f7baab32d'::uuid, 'open',   null,                                  null,       'cancelled', 'cleanup-2026-12-09: test client')
)
update follow_ups f
   set status      = t.new_status,
       resolved_at = now(),
       resolved_by = t.reason
  from targets t
 where f.id = t.id
   and f.status = t.seen_status
   and f.resolved_at is not distinct from t.seen_resolved_at
   and f.resolved_by is not distinct from t.seen_resolved_by
returning f.id, f.status, f.resolved_by;
-- Expect 34 rows. If fewer, someone closed a row by hand first; that is fine.

commit;

-- Check after apply (expect open 62, missed 15 if nothing else changed):
-- select status, count(*) from follow_ups where status in ('open','missed') group by status;

-- Rollback (restores the exact previous status, resolved_at and resolved_by; only touches
-- rows this script changed, identified by the cleanup-2026-12-09 marker):
-- begin;
-- with prev(id, old_status, old_resolved_at, old_resolved_by) as (values
--   ('1867e27e-347f-453b-9490-804df4784ea8'::uuid, 'open',   null::timestamptz,                         null::text),
--   ('046513a2-635b-4392-a1a6-db49f17a4446'::uuid, 'missed', '2026-12-04 07:05:34.138+00'::timestamptz, 'ai'),
--   ('bd86bb18-a35a-47a6-9981-6daf64fb146d'::uuid, 'open',   null,                                      null),
--   ('03853582-a893-4bdf-868c-4c47f16b46bd'::uuid, 'missed', '2026-12-02 13:35:34.198+00',              'ai'),
--   ('02940c6b-30e9-4bf0-a519-2f20de614d63'::uuid, 'missed', '2026-12-05 13:35:34.472+00',              'ai'),
--   ('1067a93a-8b54-42cb-bd2f-64a1e3872ea7'::uuid, 'missed', '2026-12-07 13:35:34.169+00',              'ai'),
--   ('09d84442-52ff-42a0-b5ff-8292c80857c8'::uuid, 'missed', '2026-12-07 13:35:34.169+00',              'ai'),
--   ('8fdd3986-af70-4c81-8d4e-f3295b1d1fd5'::uuid, 'missed', '2026-12-07 13:35:34.169+00',              'ai'),
--   ('28044eff-324c-4677-aed0-499195a93f84'::uuid, 'open',   null,                                      null),
--   ('98a5945e-bf3f-4e83-b6c1-bc3017319d03'::uuid, 'missed', '2026-12-07 13:35:34.169+00',              'ai'),
--   ('d9aac4c5-5391-4574-9608-3d4e6f5fa210'::uuid, 'open',   null,                                      null),
--   ('d5827a17-a248-4029-b7c4-9672ce183006'::uuid, 'missed', '2026-12-01 13:35:34.158+00',              'ai'),
--   ('7c61ad00-ccb1-4445-b00e-ca427fb5d596'::uuid, 'missed', '2026-12-02 13:35:34.198+00',              'ai'),
--   ('d3ad60ac-456a-47dc-8d22-db9e25156cba'::uuid, 'open',   null,                                      null),
--   ('73ded2fd-4b0b-4bae-aa92-466fc84b7d31'::uuid, 'open',   null,                                      null),
--   ('336d6e29-10b1-444a-ade7-5ddc5062b25c'::uuid, 'open',   null,                                      null),
--   ('4897af39-2d4b-4093-9b19-7de770494216'::uuid, 'open',   null,                                      null),
--   ('f263d7c5-5ddd-46ea-8409-ca7ace3d3d5f'::uuid, 'missed', '2026-12-08 13:35:34.206+00',              'ai'),
--   ('5bace549-ea14-4d10-9a18-8d6fc44d9100'::uuid, 'open',   null,                                      null),
--   ('3d3677b8-b4d1-4150-a185-78c69e31a7fe'::uuid, 'open',   null,                                      null),
--   ('04f14446-1b3f-47d9-be2e-85b73dd3eaf8'::uuid, 'open',   null,                                      null),
--   ('d988f9da-50af-4f4a-b328-b7fe4e4b3778'::uuid, 'open',   null,                                      null),
--   ('a225a75d-de57-4729-926c-2e4dd26f41a2'::uuid, 'open',   null,                                      null),
--   ('d8ad4a6c-8eaf-4848-8fac-8b09dcb83b43'::uuid, 'open',   null,                                      null),
--   ('81b83eba-e259-43b4-aeea-d7e0930c8aef'::uuid, 'open',   null,                                      null),
--   ('e7a72d6b-ce42-4b70-acb2-4cbb1030a541'::uuid, 'open',   null,                                      null),
--   ('b3f238b0-4b43-4c46-a45d-4d4087236c72'::uuid, 'open',   null,                                      null),
--   ('64617c6a-79b1-409a-a24e-ee115a640d32'::uuid, 'open',   null,                                      null),
--   ('166da3f2-d884-4456-8d00-2f0642715d13'::uuid, 'missed', '2026-12-07 13:35:34.169+00',              'ai'),
--   ('40d6d83c-5242-443a-b131-71390f2645f6'::uuid, 'open',   null,                                      null),
--   ('7908bffc-bcf7-4b03-91d1-0f5509b44ef2'::uuid, 'open',   null,                                      null),
--   ('7ee73bdc-8088-4bc2-b8cb-1a563e01bad4'::uuid, 'open',   null,                                      null),
--   ('f00b0e82-742d-41fb-a930-5dc66272f3c9'::uuid, 'missed', '2026-12-04 13:35:34.392+00',              'ai'),
--   ('a56ec525-a238-4461-ac3a-5c9f7baab32d'::uuid, 'open',   null,                                      null)
-- )
-- update follow_ups f
--    set status      = p.old_status,
--        resolved_at = p.old_resolved_at,
--        resolved_by = p.old_resolved_by
--   from prev p
--  where f.id = p.id
--    and f.resolved_by like 'cleanup-2026-12-09%'
-- returning f.id, f.status, f.resolved_at, f.resolved_by;
-- commit;
