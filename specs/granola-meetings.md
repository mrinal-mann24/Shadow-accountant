# Granola meetings: collect, map to the client, store

Status: plan, waiting for approval. Written 22 Dec 2026. Nothing here is built.

Decision (22 Dec 2026): Granola only. No Teams auto-record. This replaces "records automatically" in
`docs/CONTEXT.md` section 6: Granola does not start by itself.

## Goal

A client meeting noted in Granola shows on that client's page, timeline and AI chat, with nobody pasting anything.

Success, measured in the pilot week:

1. Every meeting where Granola was started reaches Shadow within 30 minutes of its summary being ready.
2. No meeting is saved to the wrong client. When unsure, Shadow asks.
3. At least 80% map without a person. This is a target; today's rate is unknown.
4. No transcript of an internal or unmatched meeting is stored.

## Limits we accept with Granola only

- Someone must click the Granola notification or open the note. A forgotten click means no notes.
- No audio or video is kept, so there is no recording to replay. We store the summary and the transcript.
- India to India phone calls and incoming calls are not supported.
- Hindi is supported. Kannada, Tamil and Telugu are not in Granola's list. Test before buying for everyone.
- On a laptop, speaker names come only from speaker tags (Meet, Zoom, Teams); otherwise "Me" and "Them".

## What we found (read-only, 22 Dec 2026)

| Finding | Detail |
| --- | --- |
| Table | `va_meeting_transcripts` has every column needed. `ical_uid` is unique, `client_id` can be blank. |
| Rows | 7, none with a client, last on 29 Oct. |
| Reads | Client page, timeline and `getMeetings` already read it by `client_id`. No change needed there. |
| Email cover | 31 of 89 active clients have an email: 31 of 41 main clients, 0 of 48 sub-clients. 13 use free mail. |
| Size | Pasted notes are cut at 40,000 characters. One stored transcript is 62,559. |
| Not checked | n8n "VA - Fetch Meeting Transcripts (All GMs)" (`QZJwpP2JvUNpaEVm`) is closed to MCP. It may write this table. |

## Setup (people, not code)

1. Granola Business for each person who meets clients ($14 per person per month; API needs Business or above).
2. Granola app on each laptop, Outlook calendar connected, automatic meeting chat message switched on for consent.
3. Each person creates a personal API key with the "Personal notes" scope and enters it in n8n credentials themselves.
   Keys never go in chat, a sheet or this repo.
4. Team rules: client's email in the invite, title `Client name - topic`, click the notification, say aloud that notes
   are being taken.
5. Fill in the missing client emails, the 10 main clients first.

Why personal keys: a workspace key cannot see private notes, so people would have to share each note by hand.

## Flow

n8n collects on a fixed schedule. Shadow decides the client with plain rules. No AI in either step.

1. Every 15 minutes, for each person's key, n8n lists notes with `updated_after` = 3 days ago, all pages. The overlap
   makes a failed run harmless.
2. n8n gets each note without its transcript and posts only id, owner, title, times, invitees, attendees and
   `updated_at` to `POST /api/jobs/granola` (Bearer `CRON_SECRET`), `step: "match"`.
3. Shadow maps them and replies with the note ids it wants in full: matched ones that are new or changed, plus older
   ones whose client a person has just picked.
4. n8n fetches those with the transcript (all pages) and posts them, `step: "save"`.
5. Shadow maps again on its own side, masks credentials and saves. It never trusts a client id sent by n8n.

Limits: Granola allows 5 requests a second, so n8n sends in small batches and retries on 429 and 5xx.
No webhooks in v1: missed webhook events are not replayed, and polling already covers edits.

## Mapping rules

First rule with exactly one active client wins. Our own people are removed first (`vas.email`, intern emails, and the
company domains).

| # | Rule | Note |
| --- | --- | --- |
| 1 | Invitee email = `clients.email` | Ignore case and spaces |
| 2 | Invitee email remembered from an earlier pick | Settings row, below |
| 3 | Invitee domain = a client's email domain | Never for free mail; only if one client has that domain |
| 4 | Title starts with the client name before ` - ` or `<>` | Whole name, not part of a word |
| 5 | Otherwise | "Needs a client" |

- Two clients matched by the same rule: "Needs a client".
- Sub-clients: an email or domain match goes to the main client, unless the title names one of its sub-clients.
- Everyone invited is ours and the title names no client: skipped, nothing stored.
- Matched client is not one of the owner's clients: "Needs a client", so a wrong match cannot show data to others.
- Test clients follow `lib/test-clients.ts`.

## Storage (no new table or column)

| Column | Value |
| --- | --- |
| `ical_uid` | `granola:<note id>` (one row per note; edits update it) |
| `client_id` | The client, or blank for "Needs a client" |
| `subject`, `meeting_date`, `meeting_start`, `meeting_end`, `meeting_duration_minutes` | From the calendar event, else the transcript times. Date in IST |
| `organizer_name`, `organizer_email` | The Granola note owner |
| `all_attendees` | Name and email list |
| `poc_name`, `poc_email` | The invitee that matched |
| `transcript` | Summary first, then lines as `00:12:34 - 00:12:40 Speaker: text` |
| `transcript_status` | `generated`, or `needs_client` with a blank transcript |
| `contact_source` | `granola` |

- Limit for this path: 150,000 characters. A cut transcript is reported in the job result, never silent.
- A client picked by a person is never changed by a later run.
- Same call noted by two people: same client, start times within 10 minutes and a shared calendar event id or invitee.
  Keep the first row and report the second as a duplicate.
- Two new settings rows (data, not schema; both need approval): `meeting_client_emails` (`{email: clientId}`, free mail
  allowed because the full address is matched) and `granola_notes` (note id, calendar event id, `updated_at`, duplicate
  or dismissed; older than 30 days removed).

## Build steps (stop after each for review)

| # | Step | Files | Check |
| --- | --- | --- | --- |
| 0 | Trial: 2 people, 5 real calls, incl. Hinglish, Kannada and WhatsApp on a laptop | none | Team reads the notes and says if they are usable |
| 1 | Mapping rules and transcript format, pure functions | `lib/meetings/match.ts`, `lib/meetings/format.ts` + tests | Tests for each rule and failure case; read-only run on the 7 stored meetings |
| 2 | Save and route, dry run by default | `lib/meetings/store.ts`, `lib/meetings/job.ts`, `app/api/jobs/granola/route.ts` + tests | Fake store tests; 401 without the secret; dry run writes nothing |
| 3 | n8n flow, inactive first | n8n "Shadow - Granola notes" | One person's key, dry run result compared by hand |
| 4 | "Needs a client" list: pick, or "Not a client meeting" | `lib/data/meetings.ts`, Home page section | Note owner and Admins see it; nobody else can |
| 5 | Turn on writes: add `granola` to `JOBS_WRITE_ONLY` | Vercel env (you) | First 10 meetings checked by hand |
| 6 | One week pilot, then everyone | none | Success numbers above |

After steps 1, 2 and 4: lint, typecheck, tests, build, and an independent review of the diff.

Meetings do not touch tickets, follow-ups or decisions here. Those stay in `specs/pilot-changes-2026-12-03.md` and
`specs/meeting-decisions.md`.

## Failure cases

| Case | Behaviour |
| --- | --- |
| Key removed or expired | That person's step fails and is reported; others continue |
| Summary not ready | Granola does not list the note yet; picked up on a later run |
| No calendar event | Title rule only, else "Needs a client" |
| Transcript too large in one reply | Use the paged transcript endpoint |
| Same note sent twice | Same row, no duplicate |
| Note deleted in Granola | Shadow keeps its copy; an Admin removes it on request |
| Password spoken in the meeting | `maskCredentials` before saving. It hides known patterns, so it can miss some |
| Client changes accountant | Access follows the client, as on every screen |

## Rollback

Switch off the n8n flow and remove `granola` from `JOBS_WRITE_ONLY`. Saved rows can be found by
`contact_source = 'granola'`; deleting them needs separate approval.

## Needs your approval

1. The plan and build order above.
2. The two settings rows.
3. Unmatched meetings keep only title, time and attendees until someone picks the client.
4. Who sees "Needs a client": the note owner and Admins (proposed).
