# Evening ticket check

Status: steps 1 and 2 built 23 Dec 2026, n8n draft connected but not published. Closing is off (test mode).
v2: fully automatic. Accountants do not click or mark anything (Mrinal, 23 Dec).

## Goal

Every evening Shadow closes finished tickets by itself, and one Teams group message at 6:30 PM shows the result.

## Why

The council judges one message at a time and never looks back at the whole ticket. Of 21 tickets the accountant
called closed (Ajith, Dec 2026), 7 had the work delivered in the chat and stayed open, 10 had no clear finish in the
chat (call, bank portal, Tally, or only a screenshot), 3 looked unfinished and 1 was not a real ticket.

## Flow (Monday to Friday, IST)

1. **5:38 PM:** n8n starts the check (after the council's 5:30 run has ended, so the two never work on a ticket together). Shadow re-reads each open ticket: its messages, plus the client's chat since it
   was opened. Both models answer done, not sure or open, with the message that proves it and a one line reason.
2. **Shadow decides:**

| Result | Rule | Action |
|---|---|---|
| Sure, done | Both say done, and the proof is a real message of that client: words, or a named file that fits the request | Close by itself. Proof goes in the ticket summary |
| Not sure | Only one says done, either says not sure, or the proof is only a screenshot | Keep open, list under "Not sure" with the reason |
| Sure, open | Both say open | Keep open, list under "Still open" |

3. **6:30 PM:** n8n posts one message to the Teams group with three parts: closed by Shadow, not sure, still open.

"Not sure" tickets are checked again every evening. When a later message shows the work is done, they close by themselves.
A wrong close is undone by the council's existing reopen when the client writes about it again within 7 days.
A ticket that was opened again closes only on a message newer than the last close, so the old proof cannot close it twice.
Limit: a ticket a person closed and then opened again leaves no trace in the data, so this guard cannot see it.
Monthly bill tickets are left out: they close when the payment is recorded.

## How the parts connect

One n8n workflow, the existing draft "VA - Open Tickets EOD (Teams)":
5:38 PM trigger > skip holidays > call Shadow's check > wait until 6:30 PM > read open tickets > build message > send to group.

Shadow returns its results in the reply to n8n, so nothing extra is stored: no new table, column or dependency.
If the check fails, the message still goes out and says its result did not arrive. Tickets it had already closed are
still listed, because the closing note is in the ticket's summary.
n8n needs the job secret, saved by Mrinal as an n8n credential, never written in the workflow.

## Reuse

- Job route, secret and write switch: `lib/jobs/guard.ts`
- Model calls: `lib/council/vote.ts`. Message cleaning: `lib/ai/sanitise.ts`
- Test script pattern: `scripts/council-cases.ts`. Test sets: `scripts/ticket-check-eval.ts` (ids only, no client details)

## Build steps

| Step | What | Files | Verified by |
|---|---|---|---|
| 1 | Test set: the 21 tickets plus the open ones, answers taken from the chats, ticket ids only | `scripts/ticket-check-eval.ts` | Mrinal looks over the answers once |
| 2 | The check: prompt, rules, job, test mode only | `lib/ticket-check/*`, `app/api/jobs/ticket-check` | Unit tests, then the test set |
| 3 | Connect n8n and run 3 working days in test mode: the message says "would close", nothing closes | n8n draft | Claude checks each "would close" against the chat, Mrinal sees the result |
| 4 | Turn on automatic closing for all clients | `JOBS_WRITE_ONLY` | The daily "closed by Shadow" part, with proof |

## Pass marks

- Step 2: 0 wrong closes, and at least 5 of the 7 missed tickets come out done or not sure.
- Step 3: 0 wrong "would close" in 3 days. One wrong result means fix and restart the 3 days.

## Scale

Two model calls per open ticket per day: 52 open tickets is about 104 calls. Tickets run a few at a time inside the
300 second limit. If open tickets outgrow one run, split the runs by accountant. New clients need no setup.

## Limits

- Work finished on a call, with nothing written in the chat, cannot be seen. It stays under "Not sure" or "Still open".
- Screenshots are not read in v1. Reading them is the next improvement if "Not sure" stays long.
- It never messages clients.

## Rollback

Remove `ticket-check` from `JOBS_WRITE_ONLY`. Closing stops; the rest of Shadow is unchanged.
