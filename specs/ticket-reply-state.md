# Ticket reply state (whose turn it is)

Status: built 9 Dec 2026. Takes effect on the next council run in write mode and the next health score run.

## Problem

Tickets showed "client waiting", "SLA breached" and "Needs you now" when nothing was owed by our team.

1. The council added every client message it voted `continue` (also close and reopen) to the ticket and set
   `last_message_direction = 'incoming'`. Acks and promises ("Done", "Sure", "ok thanks", "We will update you asap.",
   "Will be cleared tomorrow", "I can share this by Dec10th") put the ticket back on us. Home, Tickets, Teams nudges
   and SLA marking (`slaCandidates`) all trust that column.
2. A team reply got no ticket when the two models voted `continue` on different tickets (no_action). In the 7 days to
   9 Dec, 28 of 88 unlinked team messages were disagreements, 8 of them continue vs continue. The client's ticket kept
   `last_message_direction = 'incoming'`.
3. The health score counted a trailing run of client acks as an unanswered run.

## Rules

**Client reply intent** (`clientReplyIntent`, pure, for incoming messages only): `ack`, `promise` or `needs_reply`.

- needs_reply, checked first: empty text; any va-bot bracket tag (`[File shared: ...]`, `[Voice note]`, `[Image]`,
  `[Location]`: the team must open it); more than 120
  characters; a question mark (also ❓); a question word anywhere (why, what, how, which, kya, kab, kaise, kitna ...)
  or at the start (when, where, who); a question form ("is it", "will you", "can you", "any update"); a request
  ("please", "pls", "kindly", "need", "bhej do", "let me know"); a message that starts with an instruction after any
  "ok sir" ("Send the invoice"); a problem or open point ("not", "no", "nahi", "but", "still", "yet", "wrong",
  "failed", "deadline"); greetings ("Hello sir" can be a nudge); any emoji other than the ack set (😡).
- ack: only ack words (ok, sure, noted, done, yes, thanks, received, got it, acknowledged, haan ji, theek hai, ho
  gaya, kar diya ...), completion words (paid, shared, sent, uploaded, cleared ...) and fillers (sir, ji, payment,
  already, it ...), with at least one real ack or completion word. Emoji only from the ack set (👍 🙏 ✅ 👌 ...).
- promise: the client commits to do something later: will, shall, I'll, we'll, going to, on it, checking, working on,
  in progress; Hinglish future (dunga, denge, karenge, ho jayega, bhejta hu, bataunga); "I can" or "we can" with an
  action verb; a time (today, tomorrow, asap, kal, aaj, by Monday, by 10th, in some time) with an action verb; or a
  bare time answer ("Tomorrow sir", "By Monday").
  Conservative: the message is split into clauses on `. , ; !` and new lines and on the words and, then, aur (soft)
  and also, meanwhile, but, bhi (hard). Every clause must be an ack ("Ok sir"), courtesy ("Apologies for the delay",
  greetings) or a promise, and at least one must be a promise. A promise clause may only use promise words: ack words,
  future and on-it words, action verbs (share, send, pay, update ...), time words, pronouns and helpers (I, we, can,
  be, kar, bhej, ho ...) and a short list of objects (invoice, bill, statement, bank, data, documents, payment,
  details, report, file, it, this, same, rest, balance). Any other word (books, TDS, password, aap, a number like
  4521) may carry a second point, so the message needs a reply. A clause soft-joined to a promise may be a bare action
  ("Will check and revert"). Examples that need a reply: "ok will send. also add the Dec invoice to books", "Sir GST
  password changed, will share tomorrow", "Sir we will pay tomorrow, deduct TDS", "kal tak ho jayega aap dekh lo".
  A promise with an emoji outside the ack set ("Will send 😡") needs a reply.
- Anything else is needs_reply. Word lists reuse `lib/touches/classify-rules.ts` and `lib/followups/prefilter.ts`
  (`ACK_WORDS`). The prefilter's promise list is not reused: it is built for recall ("bhej" also matches "bhej do").

The 120 character limit: acks and promises on WhatsApp are short (the longest eval promise is 50 characters). Past about
two lines a message usually carries new information or a second point, so the team should see it as owed.

**Late messages** (24 Dec 2026): a message older than the ticket's last one (saved by va-bot's nightly catch-up) does not
change whose turn it is when a later message on the ticket already settled it: for the client's message, any later reply
of ours; for our message, a later client message that needs a reply. A later "Thanks" settles nothing. Teams cards use a wider rule on top of this one
(`specs/teams-cards-less-noise.md`).

**Answer to our question** (`keepsTurnAfter(prevTeamBody, body)`, pure, in `lib/council/reply-intent.ts`): when the team
message the client is answering asks something (a `?`, or please, pls, kindly, confirm, approve, share, revert, shall
we, should we, can we, can you, let us know, go ahead ...; `teamAskedClient`), a bare approval ("Yes", "Ok", "haan",
"ji", "theek hai", "ठीक है", "Sure", "go ahead", 👍, "Approved") authorises us to act, so it puts the ticket on us. Only a
closing ack (thanks, done, received, noted, got it, ho gaya, paid, shared ...) or a promise keeps the turn. After a
team message that asks nothing, or with no team message before it, any ack or promise keeps the turn.

The team message is found without a new query (`teamMessageBefore` in `lib/council/job.ts`), from the recent window
already loaded for the prompt (`recentMessages`, which now also selects `conversation_id`): the latest message on the
target ticket and the message just before this one in the chat. Of those that are human team messages (not our
automatic touches), one that asks wins. A team question older than the 15 message window is not seen.

**Council** (`lib/council/job.ts`, `touch`): an incoming message that keeps the turn (above) is added to its ticket
(last_message_at, message_count, summary as before) but `last_message_direction` is not written, so the ticket keeps
whose turn it was. Applies to continue, close and reopen, and to re-applied stored verdicts (`finishStoredVerdict`).
A re-applied verdict does not read the recent window, so it treats the message as not answering a team question
(rare path: a crash between two writes).
A new ticket opened by such a message still starts as incoming: there is no earlier turn to keep, and both models
judged it new work. Outgoing messages are unchanged.

**Team reply tie-break** (`breakTeamReplyTie` in `lib/council/decide.ts`): only for a team reply (effective direction
outgoing, not an automatic touch). When both models tie the reply to an open ticket (continue or close, since
22 Dec 2026) but name different ones, the reply goes to the
candidate waiting on us (`last_message_direction = 'incoming'`): the only one, or the most recently active when both
are (model A on an exact tie). When neither is waiting on us it stays no_action. The result is always continue: closing
needs both models to vote close on the same ticket. Client messages still need both models to agree on the ticket. The verdict row keeps both votes and the final ticket (`agreed` stays false); the rule is in the job's
`outcomes[].final.rule` and a `console.info` line. It is not written to the row: no existing column fits
(`claude_reasoning` and `gpt_reasoning` are each model's own reasoning), and the row already identifies it: two
continue or close votes with different targets and a final `continue` can only come from this rule.

**Client new vs reopen** (`breakClientReopenTie`, 22 Dec 2026): only for a client message. When one model votes new and
the other reopen, both agree the client needs something, so the named closed ticket is reopened instead of the message
being dropped (10 messages were lost this way from 24 Nov to 22 Dec). If it was really a new topic, it sits on the
reopened ticket under the old title: there is no screen to split a ticket. The prompt tells both models that a full new
set of document details is new even when a recently closed ticket matches.

**Closing on our delivery** (`COUNCIL_SYSTEM_PROMPT`, 22 Dec 2026): when our team has sent or confirmed everything the
ticket asks for, the vote is close, without waiting for the client to confirm. Pending items, promises, drafts for
approval and inputs the client sends for work we owe keep it open. Checked with `scripts/council-cases.ts`
("delivered:" and "not finished:" cases).

**Health score** (`messageEvents` in `lib/scoring/index.ts`): an incoming run made only of acks and promises owes no
reply: it is not counted as unanswered, and our later message is not a lag (a client "Done", then our "thanks" a day
later, is not a slow reply). One needs_reply message makes the whole run count, from its first message as before.
The health score does not apply the answer-to-our-question rule (it reads no ticket).

**Team page** (`buildTeamOverview` in `lib/data/admin.ts`): the "waiting on us" figure on each accountant card counts
`isWaitingOnUs` tickets (the client wrote last), the same rule as Home and the Tickets waiting clock. Tickets where our
team wrote last are no longer counted. The agent's `teamOverview` tool returns it as `ticketsWaitingOnUs`.

**Teams cards**: `TicketForCard.slaBreached` is the stored history flag; no card shows it. Anything that shows a breach
must use `isSlaBreachedNow`.

## Where

| Piece | File |
|---|---|
| Classifier (pure) and eval set | `lib/council/reply-intent.ts`, `lib/council/reply-intent.test.ts` |
| Answer to our question (pure) | `lib/council/reply-intent.ts` (`keepsTurnAfter`, `teamAskedClient`) |
| Keep direction on ack or promise | `lib/council/job.ts` (`teamMessageBefore`, `keepsTurn`, `touch`) |
| Ticket of each recent message | `lib/council/store.ts` (`conversation_id` in `MESSAGE_COLUMNS`, same queries) |
| Waiting on us per accountant | `lib/data/admin.ts` (`buildTeamOverview`) |
| Team reply tie-break | `lib/council/decide.ts` (`breakTeamReplyTie`), called in `lib/council/job.ts` |
| Client new vs reopen | `lib/council/decide.ts` (`breakClientReopenTie`), called in `lib/council/job.ts` |
| Closing on our delivery | `lib/council/prompt.ts` |
| Candidate direction for the tie-break | `lib/council/store.ts` (`last_message_direction` in the existing ticket read) |
| Unanswered runs and lags | `lib/scoring/index.ts` (`messageEvents`) |

No new tables, views, columns or queries: the tie-break reads `last_message_direction` in the same ticket query the
council already makes, and the recent window query also selects the existing `client_messages.conversation_id`. Readers (Home, Tickets, Teams, SLA marking) are not changed; they follow the column.

## Failure cases

- A promise with new information made only of promise words keeps the turn (rare: the word list is short). Plain
  promises that use other words ("Will try to send to CA today") now need a reply: safe, the old behaviour.
- A team question outside the 15 message window, or a re-applied verdict, is not seen: a bare "Yes" then keeps the
  turn as before this rule.
- An ack on a ticket already waiting on us moves `last_message_at`, which restarts the SLA clock from the ack. Same as
  before this change.
- A promise is not tracked as a promise here (no due date). Follow-ups (`lib/followups`) handle that separately.
- Tickets already on us because of an old ack are not fixed by this change; they move when the next message lands.
  Old rows need a separate, approved cleanup.
- Tie-break picks the wrong ticket when two tickets wait on us and the reply is about the older one. The verdict keeps
  both votes so it can be reviewed.

## Rollback

Code only, no data change to undo. Revert the commit; the next council run uses the old rules. Tickets touched while
the rule was live keep their direction until their next message.

## Old SLA flags (22 Dec 2026)

`sla_breached` now belongs to the latest wait. Home counted tickets as breached that the team had answered in time,
because nothing cleared an earlier breach. The council clears it when the client's message starts a new wait (we spoke
last, or the ticket was closed), and in the SLA step when the team answered the last client message within the SLA time.
A chase in the same wait, a holding reply ("will check"), an automatic message from Shadow or a late reply keeps it. An earlier breach is therefore not kept once a new wait starts.

Home also says how many older tickets still wait on us and how many older follow-ups are due, next to its 7-day numbers.
