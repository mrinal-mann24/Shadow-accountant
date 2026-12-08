# Shadow Issues V1: bugs and feature requests about Shadow, inside Shadow

Status: **approved 8 Dec 2026**. Step 0 (table) applied; steps 1 to 7 built (not committed); not tried in real Teams yet. Open decisions use the defaults below until answered.
Schema: `supabase/applied/2026-12-08-shadow-issues.sql` (table `shadow_issues`, approved and applied 8 Dec 2026).

## Why

The pilot team (interns, Senior Accountants, Admins) finds bugs and wants changes in Shadow (web) and Shadow in
Teams. Today that reaches the engineer by WhatsApp, Teams messages or in person, and gets lost. One list, in Shadow,
that the engineer works like a small Jira board, gives:

- every bug and idea in one place, with the page and context captured automatically;
- the reporter told in Teams when their issue is fixed (closes the loop, helps adoption);
- Admins (and Raghav) see what was raised and what was shipped, without asking.

Naming: client tickets already exist (`conversations`, the Tickets page). To avoid mixing the two, these are called
**Issues** everywhere (UI, code, table). "Ticket" stays reserved for client tickets.

## Scope

In V1:

1. **Report** a bug, feature request or question from any page of Shadow (button in the top bar) and from the
   Shadow bot in Teams (a typed command).
2. **Issues page** `/issues`: the engineer triages and edits; Admins see everything read-only; interns and Senior
   Accountants see only the issues they raised.
3. **Teams cards**: new issue to the engineer's 1:1 chat; status change to the reporter's 1:1 chat.
4. Engineer can add a note (comment) on an issue; the reporter sees it.

Not in V1 (later, only if asked): screenshots / attachments (see Open decision 1), AI triage or duplicate detection,
votes, sprints / estimates, linking to GitHub commits or PRs, email notifications, SLA on issues.

## Who can do what

| Role              | Raise | See                                   | Edit (status, priority, assignee, notes) |
| ----------------- | ----- | ------------------------------------- | ---------------------------------------- |
| Intern            | yes   | own issues only (with engineer notes) | no                                       |
| Senior Accountant | yes   | own issues only (with engineer notes) | no                                       |
| Admin             | yes   | **all issues, read-only**             | no                                       |
| Engineer          | yes   | all issues                            | **yes**                                  |

- An Engineer "viewing as" someone is read-only (same rule as everywhere: `assertNotViewingAs`).
- Reporters may add a comment on their own issue (to answer "can you share more?"). They cannot change status.
  (If you want reporters fully read-only after submit, say so; it removes one action.)
- Scope is enforced in `lib/data/issues.ts` on every read and write, by `AppUser` (CLAUDE.md hard rule). The browser
  never queries Supabase. The table is service role only.

## What an issue holds

| Field                                   | Set by              | Notes                                                                                                 |
| --------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------- |
| `number`                                | system              | Shown as **SHD-12**. Identity column, so keys are short and readable in Teams                         |
| `type`                                  | reporter            | `bug`, `feature`, `question`                                                                          |
| `title`                                 | reporter            | 5 to 120 chars                                                                                        |
| `description`                           | reporter            | up to 4,000 chars. For bugs the form prompts: what you did, what happened, what you expected           |
| `area`                                  | reporter            | `web` (Shadow site), `teams` (Shadow bot), `data` (wrong numbers, missing messages or files), `other` |
| `severity`                              | reporter, bugs only | `blocker` (cannot work), `major`, `minor`                                                             |
| `priority`                              | engineer            | `p0` to `p3`, empty until triaged                                                                     |
| `status`                                | engineer            | `new`, `triaged`, `in_progress`, `done`; or `wont_do` / `duplicate` (closed states)                   |
| `assignee_email`                        | engineer            | an engineer; empty means unassigned                                                                   |
| `duplicate_of`                          | engineer            | issue number, when status is `duplicate`                                                              |
| `reporter_email/name/role`              | system              | from the signed-in user, never from the form                                                         |
| `source`                                | system              | `web` or `teams`                                                                                      |
| `context`                               | system              | page path, viewing-as flag, browser, app version (`VERCEL_GIT_COMMIT_SHA`), Teams conversation type    |
| `activity`                              | system              | append-only list: created, status / priority / assignee changes, comments (who, when, text)          |
| `created_at`, `updated_at`, `closed_at` | system              |                                                                                                       |

Text rules: `maskCredentials` on title, description and comments before storing (people paste client logins into bug
reports). No client data is copied in: the page path (e.g. `/clients/abc`) is stored, not the client's messages.

## Screens

**1. Report button (every page, every role).** Top bar "Report an issue" opens a sheet: type (Bug / Idea / Question),
title, description, area (prefilled `web`), severity (bugs only). The current page path is captured silently and
shown as "Page: /tickets" so the reporter knows. Submit shows "Sent as SHD-12. You will get a Teams message when it
changes." Rate limit: 20 issues per person per day (stops a stuck button or loop, not people).

**2. `/issues` page** (nav item "Issues" for all roles; label "My issues" for interns and Senior Accountants).

- Engineer: board with columns New, Triaged, In progress, Done (last 14 days), plus a list view with filters
  (type, area, status, reporter) and search by number or title. Click opens the issue: all fields editable, activity
  feed, comment box. Closed states (Won't do, Duplicate) live under a "Closed" filter.
- Admin: the same board and list with no edit controls (read-only badge in the header).
- Intern / Senior Accountant: a simple list of their own issues with status chips; click shows the engineer's notes
  and lets them reply.

**3. Engineer System page** gets one stat: "Issues: 4 new, 2 blockers" linking to `/issues?status=new`.

Design follows `app/globals.css` tokens; one accent button per screen (Submit / Save). No em dashes in copy.

## Shadow bot in Teams

Deterministic commands, no AI (same style as `link`, `unlink`, `channels`), in the 1:1 chat:

- `bug <text>` / `idea <text>` / `question: <text>`: the first line is the title, the rest the description.
  `question` needs the colon (decided in build), so an ordinary "Question about GST for Acme?" still goes to Ask
  Shadow. Text over 4,000 characters gets a plain "too long" line instead of a card. The bot
  replies with a confirm card (type, title, area `teams`, Send / Cancel). Send creates the issue and the card turns
  into "Sent as SHD-12". The confirm step avoids accidental issues from casual messages.
- `my issues`: the reporter's open issues with status.
- `help` card gets an "Issues" section.

A double Send raises one issue, best effort without a unique key in the table: a second click on the same server
waits for the first, and the same person, type, title and detail from Teams in the last 10 minutes is taken as
already raised. The bot checks the role again on the card click (same as Save / Remind). The text waiting for Send is carried in the
card's own action data (max 4,000 chars) and validated again on click, so `teams_chat` (and its kind check) is not
changed. No other schema change.

**Notifications** (built on the existing routing in `lib/teams/routing.ts`):

- New issue: every **Engineer's** 1:1 chat (new `engineers()` route: like `escalations()` but role `engineer` only,
  no channel fallback). Blockers say so in the card heading.
- Status change to `done`, `wont_do`, `duplicate`, or a new engineer comment: the **reporter's** 1:1 chat, with the
  note and an "Open in Shadow" link. Nothing for priority or assignee changes (noise).
- A reply from the reporter (their comment): every Engineer's 1:1 chat, so it is not lost (added in build).
- Nobody gets a card about their own change. Moving between two closed statuses (Done to Won't do) tells the reporter again.
- Admins get no cards (they look at the page). Change if Raghav wants a daily digest instead.

Sent right after the write (best effort, logged on failure), not by a cron: issues are rare and the engineer wants
them at once. A failed send never fails the create.

## Plan (each step small, verified, stop after each)

| #   | Step                                                                                                  | Files                                                                                                           | Risk                                                             | Verified by                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 0   | **Approve schema**, then apply `shadow-issues.sql` (you approve in chat; I never apply without it)     | `supabase/proposals/shadow-issues.sql`, moved to `supabase/applied/`                                            | Low: new table only, nothing reads it yet. Rollback is one drop   | `list_tables` shows it; RLS on, no policies; anon and authenticated cannot select                |
| 1   | Types, validation (zod) and pure rules: who sees / edits what, allowed status moves, activity entries  | `lib/issues/types.ts`, `lib/issues/rules.ts`, `lib/issues/rules.test.ts`                                         | Low                                                              | Unit tests per role (4 roles plus viewing-as), invalid input, masking                            |
| 2   | Data layer, scoped by `AppUser`                                                                       | `lib/data/issues.ts`, export from `lib/data/index.ts`, `lib/data/issues.test.ts` (fake db like other data tests) | Medium: a scope bug would leak other people's reports            | Tests: intern sees only own; admin sees all but update throws `ForbiddenError`; engineer edits  |
| 3   | Report sheet and server action                                                                        | `components/issues/report-sheet.tsx`, `components/shell/top-bar.tsx`, `app/(app)/issues/actions.ts`              | Low                                                              | Typecheck, action tests, manual submit on `npm run dev` per role                                |
| 4   | `/issues` page: board, list, detail, read-only mode, nav item                                        | `app/(app)/issues/page.tsx`, `components/issues/*`, `components/shell/nav.ts` (and `nav.test.ts`)                | Low                                                              | Nav test per role; browser check as engineer, admin (no edit controls), intern (own only)      |
| 5   | Teams: notify engineers on create, reporter on close or comment                                       | `lib/teams/routing.ts` (`engineers()`), `lib/teams/cards.ts` (issue cards), `lib/issues/notify.ts`              | Medium: wrong routing sends to the wrong person                  | Routing tests (engineer only, no admin, no channel fallback); card tests                        |
| 6   | Teams commands `bug / idea / question / my issues` and the confirm card                               | `lib/teams/bot.ts`, `lib/teams/cards.ts`, `lib/teams/bot.test.ts`                                               | Medium: bot.ts is large and live                                  | Bot tests with injected deps; one real try in a pilot Teams 1:1 after deploy                    |
| 7   | Engineer System stat, help card text, README                                                          | `app/(app)/engineer/page.tsx`, `lib/teams/cards.ts`, `README.md`                                                | Low                                                              | Visual check                                                                                    |

Every step: `npm run lint`, `typecheck`, `test`, `build`, then a fresh-agent review of the diff before merge.
Rough effort: 2 to 3 working days for steps 0 to 7. Steps 1 to 4 alone give a working web version; 5 and 6 add Teams.

## Challenge (staff-engineer pass on this plan)

- **Do we need a table at all?** Options looked at: (a) a `settings` JSON row like `team_members`: rejected, a growing
  list with concurrent writes in one JSON value loses updates; (b) GitHub Issues: no schema change, but interns would
  need GitHub accounts and Admins lose the in-Shadow view; (c) reuse `conversations`: those are client tickets, and
  the council, metrics and HubSpot counts all read it, so internal issues there would corrupt client numbers.
  One small table is the simplest safe option.
- **One table, not two.** Comments and history live in `activity jsonb` on the row. At our size (tens of issues a
  month, one engineer) a comments table is over-engineering. Two people writing the same issue at once is handled by
  an `updated_at` check on update (reject and ask to reload), so a comment never overwrites a status change.
- **Kept out on purpose:** AI triage, attachments, edit rights for Admins, email. Each can be added later without
  changing V1.
- **Security:** reporter identity comes from the session, never the form; service role only; scope in code with
  tests; `maskCredentials` on all free text; the Teams confirm card re-checks the role on click; rate limit per user.
- **Assumption to confirm:** "Shadow Bot" means the Shadow Teams bot (the one interns and seniors chat with), not the
  WhatsApp va-bot. The va-bot is not touched (CLAUDE.md).

## Open decisions (need your answer before Build)

1. **Screenshots.** Bugs are much easier with a screenshot. There is no Supabase Storage bucket today. Options:
   (a) V1 without screenshots, paste a link if needed (recommended, smallest); (b) add a private bucket
   `issue-attachments` (another storage change to approve, signed URLs served by our server only); (c) upload to
   SharePoint "VA Documents" under a `Shadow Issues/` folder (no new storage, but the app has no Graph upload code or
   credential today).
2. **Reporter comments**: allowed (as above) or fully read-only after submit?
3. **Admin cards**: none (as above), or a daily digest in Teams?
4. **Who else edits**: only the Engineer role (as asked), or also a named Admin later?

## Done when

- An intern raises a bug from the Tickets page and from Teams; the engineer gets a Teams card within a minute.
- The engineer moves it to Done with a note; the intern gets a Teams card with the note.
- An Admin sees both issues on `/issues` with no way to edit; an intern sees only their own.
- Lint, typecheck, tests and build pass; role tests prove the scope.
