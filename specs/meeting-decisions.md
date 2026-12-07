# Meeting decisions: pull out and score the decisions in client meetings

Status: plan, waiting for approval. Written 7 Dec 2026 from a read-only look at the code and Supabase VA, after the
VA EOD meeting (Raghav: onboarding meetings set the client's scope; Shadow should know it and flag when an ask goes
beyond it).

## Goal

Every client meeting saved in Shadow, onboarding first, gives a short list of decisions. Each decision says what was
decided, who agreed, the minute it was said, and how firm it is. Together they become the client's scope baseline.

Success:

1. A meeting linked to a client gets its decisions within 30 minutes, with no one pressing anything.
2. Every decision cites the meeting and the minute ("Onboarding call, 7 Dec, 00:12:34") and a short exact quote.
   A decision whose minute or quote is not in the transcript is dropped, never shown.
3. Each decision has a firmness score: Committed, Tentative or Discussed, with a confidence.
4. The client page shows a Decisions section; the senior accountant can accept, reject or mark one as replaced.
5. The AI chat can answer "what did we agree with this client about GST filing?" from decisions, with the citation.

Not in this spec (phase 2, its own spec): flagging WhatsApp asks that go beyond the agreed scope.

## What we found

| Finding | Detail |
| --- | --- |
| Where meetings live | `va_meeting_transcripts` (client_id, subject, meeting_date, meeting_start, organizer, all_attendees, transcript). Shown on the client page, timeline and AI chat (`getMeetings`). |
| How they get in | Teams "Save" in the Shadow bot (`lib/data/transcripts.ts`, the user picks the client) and the n8n meeting flows. |
| Data today | 7 transcripts, **0 linked to a client**, none since 1 Nov. So the pipe exists but is not used yet. |
| Transcript format | Lines like `00:12:34 - 00:12:40 Speaker: text`. 11,000 to 63,000 characters per meeting (9 to 52 minutes). |
| Size limit | Teams Save keeps the first 40,000 characters (`MAX_TRANSCRIPT_CHARS`). 2 of the 7 stored transcripts are longer, so their ends would be lost. |
| Jev | In this repo Jev appears only in Shadow GTM (lead score rubric, buckets, sentiment). There is no Jev code in Shadow Ops. |
| Pattern to reuse | The follow-ups extractor (`lib/followups`): one structured call (`generateObject` + zod), temperature 0, one retry, `maskCredentials` in and out, an eval set and an eval script. |
| Storage | No table for decisions. `follow_ups` is for chases (reminders and nudges fire on open rows), so it must not hold decisions. |

## Design

### 1. Input

One meeting row with a `client_id` and a transcript, plus the client name and our team's names (from `vas`) so the
model can tell our side from the client's.

Long transcripts are cut into windows of about 20,000 characters at line boundaries (no line split), with the last
2 minutes of the previous window repeated for context. Decisions from all windows are merged and deduplicated.

### 2. Output (per decision)

| Field | Meaning |
| --- | --- |
| `category` | scope, pricing, deliverable, deadline, data_access, process, other |
| `decision` | What was decided, one short sentence starting with the subject ("We file GSTR-1 by the 11th") |
| `owner` | our_team, client, both |
| `speaker` | Who said it, as written in the transcript |
| `at` | The transcript time, HH:MM:SS |
| `quote` | Exact words from the transcript, at most 200 characters |
| `firmness` | committed, tentative, discussed |
| `confidence` | 0 to 1, how sure the model is that this is a real decision |
| `due_date` | YYYY-MM-DD when a date is agreed, else null |

Checks in code, not trusted to the model: `at` must be a time that appears in the transcript, `quote` must be found in
the transcript (spaces and case ignored), categories and firmness must be from the lists, at most 25 decisions per
meeting, text masked with `maskCredentials`. Anything that fails is dropped and counted in the job report.

### 3. The score

The score is the firmness plus the confidence, so a person sees at a glance how much to rely on it:

| Firmness | When | Example |
| --- | --- | --- |
| Committed | Both sides clearly agree, or one side commits and the other accepts | "Yes, from next month you send the bank statement by the 5th." "Okay, done." |
| Tentative | Agreed in principle, with a condition or "let's try" | "Let's try Zoho for a month and see." |
| Discussed | Raised, no agreement | "Can you also do payroll?" "We'll check and come back." |

If a later line in the same meeting changes a decision, only the later one is kept as active; the earlier one is
kept as replaced. Decisions under 0.5 confidence are hidden by default and shown under "Low confidence".

### 4. Storage (needs approval: schema change)

Proposed new table `meeting_decisions`, RLS on with no policy (service role only, same as `va_meeting_transcripts`):

```sql
create table public.meeting_decisions (
  id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references public.va_meeting_transcripts(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  category text not null check (category in ('scope','pricing','deliverable','deadline','data_access','process','other')),
  decision text not null,
  owner text not null check (owner in ('our_team','client','both')),
  speaker text,
  at_time text not null,
  quote text not null,
  firmness text not null check (firmness in ('committed','tentative','discussed')),
  confidence numeric not null check (confidence between 0 and 1),
  due_date date,
  status text not null default 'active' check (status in ('active','replaced','rejected')),
  reviewed_by text,
  reviewed_at timestamptz,
  model text not null,
  created_at timestamptz not null default now()
);
create index meeting_decisions_client_idx on public.meeting_decisions (client_id, status);
create unique index meeting_decisions_meeting_at_idx on public.meeting_decisions (meeting_id, at_time, md5(decision));
alter table public.meeting_decisions enable row level security;
-- Rollback: drop table public.meeting_decisions;
```

Which meetings are done is kept in a `settings` row, `meeting_decisions_done` (`{meetingId: {at, model, count}}`),
the same way as `touches_sent`. Re-running a meeting (for example after a better prompt) deletes its rows and writes
them again, unless someone has reviewed them.

Fallback if the table is not approved: run steps 1 and 2 below only (extractor and eval, no writes) and decide later.

### 5. The job

`/api/jobs/meeting-decisions`, every 30 minutes, Bearer `CRON_SECRET`, dry run unless `meeting-decisions` is in
`JOBS_WRITE_ONLY` (same switch as every job). Picks meetings with a client, a transcript and not yet done, newest
first, at most 5 per run. Dependent queries checked: nothing in n8n, va-bot or the anon key reads this new table.

### 6. Screens and chat

- **Client page, Decisions section:** grouped by category, newest meeting first. Each row: decision, firmness pill,
  owner, "Onboarding call, 7 Dec, 00:12:34" (opens the meeting at that line), quote on hover. Accept, Reject and
  Replaced for the client's senior accountant, Admin and Engineer. Interns read only.
- **AI chat:** a `getDecisions` tool for the open client, so answers cite the meeting and minute.
- Scoped like every screen: through `lib/data`, by the signed-in user's clients.

## Eval set (built before the extractor, per CLAUDE.md)

18 made-up transcript snippets in `lib/meetings/decision-cases.ts` (no real clients), each with the expected decisions:

1. Clear commitment by our team with a date ("We'll close October books by 20 Nov").
2. Client commits to send data monthly by a date.
3. Tentative trial ("let's try for a month").
4. Client asks for an extra service, we say we'll check (Discussed, owner client).
5. Client asks for an extra service, we say no (Committed: not in scope).
6. Pricing agreed with a number.
7. Pricing raised, not agreed.
8. Data access given in the meeting (logins shared): decision kept, credentials masked.
9. Decision changed later in the same meeting (earlier one replaced).
10. Small talk and intros only: no decisions.
11. Same decision said twice: one row.
12. Hinglish ("haan, 5 tareekh tak bhej denge").
13. Unnamed speaker ("Speaker 2").
14. A decision split across a window boundary.
15. Our team's internal aside ("I'll ask Shruti"), not a client decision.
16. A question that sounds like a decision ("so we file by the 11th?") with no answer: Discussed.
17. Deadline without a date ("by month end"): due_date resolved to the month end of the meeting date.
18. A long onboarding with 8 decisions across categories.

Targets: decision recall 0.85 or better, precision 0.85 or better, firmness right on 80% or more, and 100% of shown
decisions with a valid minute and quote (enforced in code). `scripts/decisions-eval.ts` prints per-case pass or fail,
like `scripts/followups-eval.ts`.

## Failure cases

| Case | Behaviour |
| --- | --- |
| Meeting has no client | Skipped. Shows in the job report as "needs a client". |
| Transcript has no timestamps (summary only) | Decisions kept with the quote only, minute shown as "time not in notes". |
| Model returns an invalid object | One retry, then the meeting is skipped and retried next run (max 3 tries, then reported). |
| Minute or quote not found in the transcript | That decision is dropped and counted. |
| Credentials spoken in the meeting | Masked before the prompt and before saving. |
| Transcript longer than 40,000 characters via Teams Save | Cut today (open question 4). |
| Engineer viewing as someone | Read only (`ViewAsReadOnlyError`). |

## Build steps (each small, stopped after for review)

1. `lib/meetings/decisions/` types, prompt, extractor with the code checks; `decision-cases.ts` and
   `scripts/decisions-eval.ts`. Run the eval and share the numbers. No database.
2. `supabase/proposals/meeting-decisions.sql` (the SQL above). You apply it.
3. Store, job route and settings ledger, with tests on a fake store. Dry run on the live meetings.
4. Client page Decisions section with Accept / Reject / Replaced. Checked in the browser.
5. `getDecisions` tool for the AI chat. Tests.
6. Lint, typecheck, tests, build; independent review.

## Open questions

1. Approve the new `meeting_decisions` table (section 4)? Without it, only steps 1 and 2 can be built.
2. How do Raghav's Claude meeting recordings reach Shadow: a transcript with timestamps, or a summary? Who saves them
   to the client (Teams Save, or an n8n step)?
3. Who reviews decisions: the client's senior accountant (proposed), or Admin?
4. Raise the Teams Save limit from 40,000 to 80,000 characters so long onboarding calls are not cut?
5. Model: the follow-ups model (fast, cheap), or a stronger one for long onboarding calls (about 15,000 to 20,000
   tokens per meeting)?
6. Name: call this extractor "Jev" in the UI, or keep "Decisions"?
