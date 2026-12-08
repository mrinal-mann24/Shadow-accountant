-- APPLIED 8 Dec 2026 to Supabase VA (approved in chat: "Approve, start step 0"). Shadow Issues V1 (specs/shadow-issues-v1.md): bugs, feature requests and questions about
-- Shadow itself, raised by interns, Senior Accountants and Admins, worked by the Engineer.
-- Verified after apply: RLS on, 0 policies, anon and authenticated have no select or insert, 0 rows.
--
-- Service role only (RLS on, no policies), like teams_chat: every read and write goes through lib/data/issues.ts,
-- scoped by the signed-in user. anon and authenticated can read nothing.
-- Comments and history live in `activity` (append-only JSON list) to keep this to one table.
--
-- Rollback: drop table if exists public.shadow_issues;

create table if not exists public.shadow_issues (
  id uuid primary key default gen_random_uuid(),
  number integer generated always as identity unique,               -- shown as SHD-<number>
  type text not null check (type in ('bug', 'feature', 'question')),
  title text not null check (char_length(title) between 5 and 120),
  description text not null default '' check (char_length(description) <= 4000),
  area text not null default 'web' check (area in ('web', 'teams', 'data', 'other')),
  severity text check (severity in ('blocker', 'major', 'minor')),  -- bugs only, set by the reporter
  priority text check (priority in ('p0', 'p1', 'p2', 'p3')),       -- set by the engineer when triaged
  status text not null default 'new'
    check (status in ('new', 'triaged', 'in_progress', 'done', 'wont_do', 'duplicate')),
  assignee_email text,
  duplicate_of integer references public.shadow_issues (number),
  reporter_email text not null,
  reporter_name text not null,
  reporter_role text not null check (reporter_role in ('intern', 'senior_accountant', 'admin', 'engineer')),
  source text not null default 'web' check (source in ('web', 'teams')),
  context jsonb not null default '{}'::jsonb,                        -- page path, browser, app version, viewing-as
  activity jsonb not null default '[]'::jsonb,                       -- [{ at, by, kind, from?, to?, text? }]
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint shadow_issues_severity_bug_only check (severity is null or type = 'bug'),
  constraint shadow_issues_duplicate_needs_ref check (status <> 'duplicate' or duplicate_of is not null)
);

create index if not exists shadow_issues_status_idx on public.shadow_issues (status, created_at desc);
create index if not exists shadow_issues_reporter_idx on public.shadow_issues (lower(reporter_email), created_at desc);

alter table public.shadow_issues enable row level security;
-- No policies: only the service role (server code) reads or writes this table.
revoke all on public.shadow_issues from anon, authenticated;
