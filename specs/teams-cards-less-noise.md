# Fewer, more useful Teams cards

Status: built 24 Dec 2026. No schema change. Takes effect when deployed.

## Problem

In the 9 days to 24 Dec Shadow sent 219 follow-up cards (one per item, so one request for four bank statements was four
cards) and escalated clients who had only sent a photo. People stop reading. One client who asked to leave got a single
escalation and then nothing.

## Rules

1. **One follow-up card per client and person** (`runAlerts` in `lib/followups/job.ts`, `followUpGroupCard`). All alerts
   of one run for the same client and the same chats go on one card, by type, most urgent first, at most 10 lines and
   then "and N more in Shadow". One item keeps the old card. Each item keeps its own claim in `teams_notifications`, so
   nothing is told twice; a failed card releases all its claims. An item is marked reminded or escalated only when all
   its cards went out. A grouped card has only "Open in Shadow", also when it goes to the Admins. The limit of 25 a run
   now counts cards, not items.
2. **No escalation when nobody waits for an answer** (`clientOnlyInforms`, `onlyInforms`). When everything the client
   wrote on the ticket since our last message is a file or a file link with at most a label, a short update ("Ok will
   check with staff", "Documents sent via email"), or an ack that does not answer our question, the senior gets no card.
   The interns still get the reminder, because someone must open the file. Any question, request, problem, voice note
   or unknown word in one of those messages: escalated as before. A caption counts as a label only when every word is on
   a fixed list (`LABEL_WORDS`), and a file named like a notice or demand is escalated. A holding reply ("Will check and
   revert") answers nothing, so what the client wrote before it still counts. Messages that cannot be read: escalated.
   The ticket itself does not change: it still shows as ours to answer.
3. **Late messages** (`turnSettledLater` in `lib/council/job.ts`). A message saved late does not change whose turn it is
   when a later message already settled it (see `specs/ticket-reply-state.md`).
4. **Ticket cards only Mon to Sat, 10:00 to 19:00** (`runTeamsNotifyJob`), like follow-up cards. Tickets created outside
   these hours get their card at 10:00 on the next business day: the "new ticket" window is 120 business minutes.
   Closed tickets still update their old cards at any hour.
5. **Promises** (`lib/followups/prompt.ts`). "Will revert in case of any query" is not a promise. "Before 1st January"
   is due on 31 December.
6. **Serious tickets repeat daily** (`SERIOUS_TAGS`: `escalation`, `complaint`). After the first escalation, one more on
   each business day, headed "Still no reply", with ref `<ticket>@<message time>#<day>`, until the ticket is closed or
   anyone on our team writes in the client's group. No 7-day limit, a Start click does not stop it, and rule 2 does not
   apply.

## Not changed

The approval cards for WhatsApp reminders keep their own hours (`lib/touches`). Rows already stored with a wrong promise
or due date are not corrected by this change.
