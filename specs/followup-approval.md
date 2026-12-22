# Follow-up approval: the accountant approves every client reminder

Status: approved 22 Dec 2026. Steps 1 to 7 are built and reviewed (rules, job, saved answers, the Teams card, the client page and no duplicate chase cards). Deploy them
together, first with `NUDGES_MODE=shadow`. No schema change, no new
dependency.
Source: call of 22 Dec 2026 (Harshit Jain, Mrinal Manna). Changes part 4 of `specs/pilot-changes-2026-12-03.md`.

## Goal

No document reminder reaches a client on WhatsApp until a person on the client's team has approved that exact text.
If the data has already come in, one click records it and the reminders stop.

**In scope:** the reminders sent by `/api/jobs/nudges`, including the ones the team schedules with "Remind client on".
**Out of scope:** the "Thank you" / "Noted" messages (`touches` job, separate decision), promises, closing tickets.

## Today

- The `nudges` job runs every 5 minutes. In live mode it sends straight to the client's group: 24 hours after the ask,
  at most 2 reminders per document, one message per client per day, office hours only.
- Up to 22 Dec the ledger shows 6 WhatsApp messages: 2 to the test client, 2 to Ayurpet, 2 to Down The Rabbit Hole.
  Last: 10 Dec.
- A separate Teams card, "Chase document", asks the accountant to chase the same documents. Accountants cannot press
  its buttons (they are told to open Shadow). 94 went out in the 7 days to 22 Dec, across all clients.
- Pilot seniors with a Shadow chat in Teams: Harshit Jain, Ajith Kumar, Deeksha Shetty. Prathiba has none, and no
  linked channel.

## New flow

1. A reminder becomes due (same rules as today).
2. Shadow posts one card per client to the senior's and interns' Teams chats. It shows the exact WhatsApp text and up
   to 3 documents.
3. The team answers:

| Click | Result |
|---|---|
| **Approve and send** | Recorded with name and time. The job sends the text within about 5 minutes, after its last checks. |
| **Already received** (one per document) | The follow-up is marked done with the person's name. The document leaves the message and the card shows the new text. If none are left, nothing is sent. |
| No click | Nothing is sent. The request ends with the office day; a new card comes the next office day while it is still due. |

4. The card is updated in every chat: "Approved by ...", "Sent at ...", or "Not sent: the client replied".

The client page shows the same waiting reminder with the same two buttons, for people without a Teams chat.

## Rules

- **Live mode always asks.** There is no setting that sends without approval. `NUDGES_MODE=off` stops everything.
- Shadow mode runs the same cards and clicks, but the final "send" is a Teams trial note, never WhatsApp.
- The text that was approved is the text that is sent. Any change to it (a document removed) needs an approval after it.
- First click wins. A second click shows who already answered.
- After approval, the job checks again just before sending: client replied, team chased it, follow-up closed, office
  hours, one message per day. If any check fails, it does not send, and the card says why.
- Reminders sent, or tried and failed, count towards the limit of 2. Unanswered cards do not.
- An approval lasts until 18:30 IST that day. It never carries over to the next day.
- A document asked more than 7 days ago with no reminder sent is dropped, as today. After a first reminder, unanswered
  cards for the second also stop after 7 days, so cards never repeat for ever.
- Who may click: senior accountant or intern of that client, or an Admin. Checked on the server at the click. Never
  while viewing as someone else.
- A client with nobody reachable in Teams: no card and no message. It waits on the client page and the job reports it.

## Where it is stored

In the existing settings row `nudges_sent`, under a new optional key `approvals`, by approval id: client, mode, documents,
text and its version, asked at, expiry, status (`waiting`, `approved`, `sending`, `sent`, `not_sent`), who, when, and the
Teams message id of every copy. Kept 30 days like the rest of the ledger, so it shows who approved each message.
It uses the same compare-and-swap as today, so approval and send cannot race; a click that loses the race reads again and
retries. "Already received" goes through the existing `followUpAction(user, id, 'done')`, which writes
`follow_ups.status`, `resolved_by` and `resolved_at`.

Chosen over `teams_notifications`, which has no place for the approved text and holds one message id per card.

## Build steps

Each step is a small diff. Stop after each.

| # | Step | Files | Risk | Check |
|---|---|---|---|---|
| 0 | Set `NUDGES_MODE=shadow` in Vercel and redeploy (Mrinal). Would-be reminders go to Teams only. | none | none for clients | a job run reports `mode: shadow` |
| 1 | Approval record: parse, ask, approve, remove a document, expire, close | `lib/touches/nudge-ledger.ts`, new `lib/touches/nudge-approval.ts` | an unreadable ledger stops all sending (safe side) | unit tests, and a ledger without `approvals` still parses |
| 2 | Job: ask first, send only approved text, then update the cards. Optional `nudgesClientIds` in `touches_enabled` limits reminders to some clients without touching the "Thank you" messages | `lib/touches/nudge-job.ts`, `nudge-store.ts`, `ledger.ts`, `types.ts` | a path that sends without approval | a test that live mode with no approval never calls the WhatsApp sender |
| 3 | Data functions: approve, mark received, list waiting. Scoped by the signed-in user | new `lib/data/reminder-approvals.ts`, `lib/data/index.ts` | access to another accountant's client | tests per role, other client, view as, and a damaged ledger is never saved over. "Already received" saves the approval before it marks the follow-up done |
| 4 | Teams card and clicks. Accountants may press this card, unlike the alert cards | `lib/teams/cards.ts`, `lib/teams/bot.ts`, new `lib/teams/approval-cards.ts`, `app/api/teams/messages/route.ts`, `app/api/jobs/nudges/route.ts` | double clicks, stale cards | bot tests for both buttons, a second click, an expired card |
| 5 | Client page: waiting reminder and both buttons. "Remind client on" says Shadow will ask first | new `components/accountant/reminder-approval.tsx`, new `app/(app)/clients/[id]/reminder-approval-actions.ts`, `page.tsx`, `components/accountant/follow-ups.tsx` | small | component tests, browser check |
| 6 | Stop the "Chase document" card while the same document has an approval card, so nobody gets two | `lib/followups/job.ts`, `lib/touches/nudge-approval.ts` | a document nobody is told about: sensitive items, old asks, and a second reminder nobody approved for 7 days must keep the chase card | tests for both cases |
| 7 | lint, typecheck, tests, build, then an independent review | `README.md`, `specs/` | | real output shown |
| 8 | Trial in shadow mode for 2 days: real cards and clicks, nothing to clients | none | none for clients | cards, clicks and outcomes match the rules |
| 9 | Live for one pilot client (`nudgesClientIds`), then the rest | settings `touches_enabled` (needs approval) | a real message to a client | the group gets a message only after a click |

The test client cannot be used for steps 8 and 9: since 9 Dec it creates no follow-ups.

Rollback: `NUDGES_MODE=off`. If the old code must come back, keep it `off` or `shadow`, because the old code sends
without asking.

## Test cases

1. Due reminder, no click: nothing sent, a new card the next office day.
2. Approved, and the client replies before the send: not sent, the card says so.
3. Three documents, one marked received: the text names two, and only that text is sent.
4. All documents marked received: nothing sent, all follow-ups done.
5. Senior and intern click together: one result, one message.
6. Approved at 18:29 and the job runs at 18:31: not sent, asked again the next office day.
7. An accountant of another client clicks: refused.
8. WhatsApp send fails: not retried (as today), the card says it failed.

## Challenge

- **Send at the click?** Faster, but Teams waits about 15 seconds for an answer and Periskope may take as long. A second
  sending path would also need its own copy of every check. The job sends within about 5 minutes instead.
- **One card per document?** Simpler buttons, but up to 3 cards and 3 WhatsApp messages. One card per client keeps today's
  one message a day.
- **Should "Already received" close the ticket?** Not now. A ticket can hold other asks, so closing it could hide open
  work. The ticket council keeps closing tickets as today.
- **Main risk: ignored cards.** Reminders then stop silently. Measure after one week: cards sent, approved, marked
  received, not answered.

## Decisions (approved with the plan, 22 Dec 2026: the recommended options)

1. Who gets the card: senior and interns, first click wins (recommended), or the senior only.
2. Reminders the team schedules itself ("Remind client on"): ask again at send time (recommended, the data may have
   come in since), or treat scheduling as the approval.

## Notes for step 4 (found while building step 3)

- "Already received" on an old card also changes the client's current reminder: refresh that reminder's cards too.
- After a send or after office close, the answer is `ok` but the document stays under `items`: the card must show it as
  received from the `followUpId` that was pressed.

## Notes for step 5

- On the client page, Done on a listed document works like "Already received": it leaves the message and the rest can still
  be approved. Not needed, Extend 1 day and a new reminder date stop the open reminder at once (`followUpActionInReminder`,
  `moveReminderDate` in `lib/data/reminder-approvals.ts`). The same buttons in Teams still leave this to the job's next run,
  where Done also ends the whole reminder.
- The panel is always rendered, so the message of an answer stays when the reminder itself is gone.

## Notes for step 6

- An approval card counts like a chase card: the chase goes out only when the team got no approval card for that document
  in the last 2 business days (the usual rest between two chases). So sensitive items, old asks and reminders nobody
  approved for 7 days get their chase card without a rule of their own.
- Only a card that was really posted in Teams counts, in the current `NUDGES_MODE`. With reminders off, or a ledger that
  cannot be read, every chase card goes out as before.
- Held chases are not counted as chases. The escalation after 3 chases, promises and repeat asks are unchanged.

## Notes for step 7 (full review of steps 1 to 6)

- A question already asked for an agreed date is not undone by an ordinary group message that day.
- The job reads the documents again just before sending: closed, or moved to another date, means not sent.
- "Remind client on" for later today is refused when Shadow already asked about that client today.
- "Already received" that could not close the follow-up says so, and the cards still show the changed reminder.
- Known and accepted: a client taken out of `nudgesClientIds` keeps its open card, but nothing is sent. The first live
  send drops the trial's approval records, so export `nudges_sent` after the trial if they are wanted. Before all 88 clients
  are on, check the size of that settings row.
