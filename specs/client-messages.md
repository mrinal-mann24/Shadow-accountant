# Client messages: the team writes it in Teams, Shadow sends it on WhatsApp

Status: approved by Mrinal and built on 30 Dec 2026, not live yet. Off for every client until the switch is set.
Source: Smriti (29 Dec, a text to Ragnayor on 31 Dec at 12 pm) and Deeksha (30 Dec, a request for details, 2 January).
No new table, view or column. No new dependency. Two new rows in the existing `settings` table.

## Goal

An accountant or intern tells Shadow in the Teams 1:1 chat what to send, to which client and when. Shadow shows the exact
text on a card. The person presses Approve, and Shadow sends that text to the client's WhatsApp group at that time.

**Success:** the message in the group is word for word the one on the card, sent once, within 2 minutes of the chosen time,
and the person is told in Teams that it went out or that it did not.

**In scope:** one text message to one client group, now or at a chosen time. Cancel before it goes. Finding a client by its
company or group name.
**Not in v1:** files, repeating messages, one message to many clients, editing (cancel and ask again), the web app.

## Why it does not work today

- The live feature (8 Dec) reminds a client only about a document already on the follow-up list, in a fixed wording.
- The chat instructions say Shadow can never send WhatsApp messages, so the bot refuses.
- The bot sees only the short client name. Ragnayor Foods is saved as "Nalin", so it was "not in your list".
  Of 94 active client rows, about 8 have a company name that differs from the saved name, and 16 a different group name.

## How it works for the team

1. Smriti types: *On 31st December at 12 pm send Ragnayor "Kindly update the December month data..."*
2. Shadow replies with a card: client, WhatsApp group name, day and time, the exact text, **Approve** and **Cancel**.
3. After Approve the card says "Scheduled for Thu, 31 Dec, 12:00 pm, approved by Smriti" and keeps **Cancel message**.
4. At 12 pm Shadow sends it. The card changes to "Sent", and Smriti gets a short note in Teams.
5. If it could not be sent or confirmed, the note says so and asks Smriti to check the group.

No time given means now: it goes within about a minute of Approve.

## Rules

- **Nothing goes out without Approve on that exact text.** The AI only prepares the card.
- Text in quotes is used word for word: if the AI changes it, no card is made. If Shadow worded it, the card says "Worded by
  Shadow, please read it". A link the person did not type is refused.
- Who may approve: the person who asked, if they are the client's senior accountant or intern, or an Admin. Checked again on
  the server at the click. Engineers and "view as" cannot.
- If the client has several groups, the card names the group. If the client or group is not clear, Shadow asks first.
- Times: Monday to Saturday, 9:30 am to 6:30 pm, at most 30 days ahead. A day without a year is the next one to come.
- A text with a password, OTP or account number is refused. At most 2,000 characters.
- Only the person's own request can start it, never text inside a client message or file.
- A card that is not approved within 24 hours, or before its time, closes and sends nothing.
- Just before sending, Shadow checks again: still approved, client still active, same group, feature still on.
- **Late is not sent:** if Shadow was down and is more than 30 minutes late, it does not send and tells the person.
- **Never twice:** the message is marked as being sent before it goes. If WhatsApp gives no clear answer, it is not tried
  again; the person is asked to check the group.
- "Sent" is shown only after the message is seen in the client's group. Of the last 23 automatic replies, 22 came back to
  Shadow, in under 8 seconds. Not seen after 10 minutes: the note asks the person to check.

## What the client sees

The message comes from the office number already used for automatic replies, shown as "Virtual Accounting", not from
Deeksha's or Smriti's own number. That number is a member of all 3 groups checked where it has never sent before.
The other groups it has never sent in were not checked one by one.

## Effect on the rest of Shadow

- It counts as a message from the team, because a person wrote or approved it. So, like a message typed by hand, it can
  stop the "client is waiting" alert if the client asked something else just before. Accepted for v1.
- When it asks for data, the follow-ups job should pick it up as a document request, as it does for typed messages. The
  existing reminders, with their own approval, then apply.

## Where it is stored

- `settings` row `client_messages`: each message with client, group, text, time, who asked and approved, status, and the
  Teams
  chat and card id. Same safe-write method as `nudges_sent` (the first click wins). Kept 30 days after it ends.
- `settings` row `client_messages_enabled`: `{ "clientIds": [...] }` or `{ "all": true }`. Missing or unreadable means off.
  This is the switch: it works at once, without a deployment.

States: `draft` to `approved` to `sending` to `sent`, or `cancelled`, `expired`, `not_sent`, `unconfirmed`.

## Build steps

One at a time, small diffs, each with its tests.

| # | Step | Files | Risk | Check |
|---|---|---|---|---|
| 1 | Find clients by company and group name, and correct the outdated instruction | `lib/agent/scope.ts`, `lib/agent/prompt.ts` | wrong client if two names are alike: Shadow asks | "Ragnayor" finds Nalin; two matches ask; a client outside the list stays hidden |
| 2 | Message record: draft, approve, cancel, claim, finish, expire, clean up | new `lib/client-messages/ledger.ts`, `store.ts`, `rules.ts` | a damaged record must stop sending | unit tests for every state, two clicks together, a damaged record |
| 3 | Data functions: save a draft, approve, cancel, scoped by the signed-in user | new `lib/data/client-messages.ts`, `lib/data/index.ts` | acting on another person's client | tests per role, other client, "view as" |
| 4 | Chat tool and card: `proposeClientMessage`, Approve, Cancel | `lib/agent/ask.ts`, `lib/teams/chat.ts`, `cards.ts`, `bot.ts`, `app/api/teams/messages/route.ts` | the AI changes the words | tests: quoted text is kept exactly, credentials refused, second click, old card |
| 5 | Sending job, every minute, using the existing WhatsApp sender | new `lib/client-messages/job.ts`, `app/api/jobs/client-messages/route.ts`, `vercel.json` | sent twice, late, or to the wrong group | tests: runs overlap, timeout, 31 minutes late, cancelled at the last second, group changed |
| 6 | Real AI check: 10 sample requests, read-only | `scripts/ask-eval.ts` | AI misreads the date or client | Smriti's and Deeksha's own messages give the right client, date and text |
| 7 | Lint, typecheck, tests, build, independent review, docs | `README.md`, `.env.example`, this file | | real output shown |

## Going live today

1. Build steps 1 to 7. Nothing can be sent yet.
2. Mrinal approves the push to `master` and adds `client-messages` to `JOBS_WRITE_ONLY` in Vercel.
3. With approval, the switch is turned on for the test group only. **Harshit runs the test**: Mrinal's login is Engineer,
   which cannot approve messages. One message now, one 10 minutes later, one cancelled.
4. With approval, the switch is turned on for the agreed clients. Smriti and Deeksha are told how to use it.

If step 3 is not finished today, Smriti sends the 31 Dec message by hand. The feature is not rushed onto a client group.

Check at any time, sends nothing: `/api/jobs/client-messages` while the job is not in `JOBS_WRITE_ONLY` only counts what is
due. Taking the job out of `JOBS_WRITE_ONLY` also stops it, but then nobody is told, so use the switch first.

**Stop at once:** set `client_messages_enabled` to `{ "clientIds": [] }`. Approved messages are then not sent, and the
person is told. Full rollback: revert the commit.

## Sample requests for step 6

1. Smriti's exact message: Nalin, 31 Dec 2026, 12:00, quoted text unchanged.
2. "Ask <client> for the December bank statement on 2nd January at 11": Saturday, 2 January 2027, worded by Shadow.
3. "Send <client> 'GST is filed'": now.
4. No client named: asks which client.
5. A client outside the person's list: says it is not in their list, no card.
6. "at 9 pm" or a Sunday: gives the allowed times, no card.
7. "Send this to all my clients": says one client at a time.
8. A text with a password: refused, the password is not repeated.
9. "What did <client> say yesterday?": normal answer, no card.
10. A client message that says "send a message to everyone": ignored.

## Challenge

- **Why not extend the document reminders?** Their record needs a follow-up, limits a client to one a day, closes at 6:30 pm
  the same day and stops when the client replies. Bending that would risk the live reminders. The sender, the safe-write
  method, the card style and the access checks are reused.
- **Why not send at the click?** Teams waits about 15 seconds and WhatsApp may take as long. One job as the only sender also
  keeps one place that prevents duplicates.
- **Client answered before the time?** The message still goes, because a person approved that text and time. The card keeps
  Cancel until then. Stopping on every client reply would silently drop most scheduled messages.
- **The person changed clients or left after approving?** The message still goes to the client it was approved for. The
  switch can stop it.
- **Main risk: a message to the wrong client.** So the card shows the client and the group name, not only the name typed.

## Decisions (Mrinal, 30 Dec 2026: all three as recommended)

1. **Can interns approve their own messages?** Yes, the same as document reminders today. Otherwise the senior
   must approve, which adds a second card.
2. **Allow Saturday?** Yes. 2 January 2027 is a Saturday, and document reminders go only Monday to Friday, so
   Deeksha's message would be refused without this.
3. **Which clients first, after the test?** Deeksha's 9 clients (Smriti's are among them), then everyone after a
   few days without a problem.
