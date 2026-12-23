-- APPLIED 9 Dec 2026 to Supabase VA (approved in chat: "Approve, build it"). Raise invoice V1 (specs/invoice-requests-v1.md):
-- interns, Senior Accountants and Admins raise an invoice request (date + amount) from the Shadow client page; the
-- Payment Automation admin page lists them in its "Invoice requests" tab. Turning a request into a Zoho quote is a
-- later step (status stays 'pending' until then).
--
-- Service role only (RLS on, no policies), like shadow_issues: Shadow writes through lib/data/invoice-requests.ts,
-- scoped by the signed-in user; Payment Automation reads with its own service role client. anon and authenticated
-- can read nothing.
-- hubspot_deal_id is copied at request time (a sub-group uses its parent's deal), because Payment Automation keys
-- every client by deal id.
--
-- Rollback: drop table if exists public.invoice_requests;

create table if not exists public.invoice_requests (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (client_id),
  hubspot_deal_id text not null,
  invoice_date date not null,
  amount numeric(12, 2) not null check (amount > 0 and amount <= 10000000),
  note text check (note is null or char_length(note) <= 500),
  requested_by_email text not null,
  requested_by_name text not null,
  status text not null default 'pending' check (status in ('pending', 'done', 'rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists invoice_requests_status_idx on public.invoice_requests (status, created_at desc);
create index if not exists invoice_requests_client_idx on public.invoice_requests (client_id, created_at desc);

alter table public.invoice_requests enable row level security;
-- No policies: only the service role (server code) reads or writes this table.
revoke all on public.invoice_requests from anon, authenticated;
