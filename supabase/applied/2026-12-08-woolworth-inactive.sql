-- APPLIED 8 Dec 2026 on Supabase VA (approved in chat). Verified Inactive, council off, 69 messages kept. Rollback at the end.
-- Written 8 Dec 2026. Data change only (clients.status, clients.council_enabled), no schema change. Needs approval in
-- chat before it is run on Supabase VA.
--
-- Request (Mrinal, 8 Dec 2026): Packworth / WoolWorth has left us, remove it from Shadow.
-- Approach: mark the client Inactive and switch its ticket council off, the same way the 35 other clients that left
-- are kept. Nothing is deleted: its 69 WhatsApp messages (last on 17 Nov) stay as history and can be shown with the
-- "Inactive" filter. Inactive clients are hidden from the default client list, get no health score, no Teams cards,
-- no follow-ups and no touches; with council_enabled off it also gets no new tickets.
--
-- Checked read-only on 8 Dec 2026: client 3618b8ee-1429-4304-b508-72b6a2aa197c "WoolWorth_VA_2026" (group "Packworth
-- group X VA"), Gayathri, Active, council on, no sub-groups, no tickets ever. HubSpot deal 326411269863 "wool worth <> VA"
-- is in stage 3128528610, which is NOT an active VA stage, so the HubSpot sync agrees (it would set Inactive itself
-- once it writes) and will not switch it back. Not in any intern's client list.
--
-- Why not a hard delete: it removes the message history for good, and nothing is gained over Inactive.

begin;

update clients
set status = 'Inactive', council_enabled = false
where client_id = '3618b8ee-1429-4304-b508-72b6a2aa197c'
  and status = 'Active';

do $$
declare n int;
begin
  select count(*) into n from clients
  where client_id = '3618b8ee-1429-4304-b508-72b6a2aa197c' and status = 'Inactive' and council_enabled = false;
  if n <> 1 then raise exception 'expected WoolWorth Inactive with council off, found %: stopping', n; end if;
end $$;

commit;

-- Rollback (back to Active with the council on, as before):
-- update clients set status = 'Active', council_enabled = true where client_id = '3618b8ee-1429-4304-b508-72b6a2aa197c';
