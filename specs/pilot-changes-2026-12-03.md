# Pilot changes, 3 Dec 2026: meeting notes, intern alerts, main groups, client follow-up

Status: part 2 approved and built on 22 Dec 2026 (live after merge and deploy). The other parts carry their own status in
the code and later specs. No schema change in any part.

## 1. Granola meeting notes as client context

**Today.** The team pastes the Granola notes into the client's WhatsApp group (Ayurpet 2 Dec and 24 Aug, Navaekadhasi
3 Jul). va-bot saves them as an outgoing team message, so Shadow already has them, but:
- The ticket council sees only the first 1,500 characters, and votes on the note like any team message.
- The follow-ups job may read the note's action items as random promises or document asks (first 1,500 characters).
- The AI chat finds it only as a message, shortened to 600 characters. The meetings list (`va_meeting_transcripts`)
  never sees it.

**Change.**
1. Recognise a meeting note: an outgoing message from a team number that is long (over 800 characters) and has the
   Granola shape (a title line like `# <Client> <> VA` or `Meeting MOM`, a date line, attendees, headed sections).
   Pure rule, unit tested on the real notes we have.
2. Save it as a meeting: insert into `va_meeting_transcripts` (existing table and columns; same path the Teams bot
   "save" uses, credentials masked). Then the AI chat, the timeline and the client page show it as a meeting with its
   date and attendees, and answers cite "meeting notes, 2 Dec".
3. Council: for a meeting note, read the whole note (up to 8,000 characters) instead of 1,500, with one prompt rule:
   "These are our meeting notes with the client. Close open tickets the notes show as done or agreed. Keep open the ones
   still pending. Do not open a ticket for our own action items." Also give the latest meeting note (last 14 days) as
   context when deciding the client's next messages.
4. Follow-ups: our action items in a meeting note ("we will share the P&L by Friday") become promises with their dates,
   read from the full note. Client action items ("client to send the bank statement") become document asks.

**Risk.** A note could close a ticket that was not really done. Mitigation: eval on the notes we have before switching
on, and the ticket shows "closed from meeting notes, 2 Dec".

## 2. Teams alerts: intern first, senior on escalation, no file cards

**Built 22 Dec 2026.** Approved with "interns first, then SA", so a new ticket goes to the intern(s) only, not to the
senior as well.

**Today.** Every ticket card, reminder and follow-up chase goes to the Senior Accountant. Escalations after 2 business
hours go to Admins. Interns get nothing (only the touches trial notes). Interns and seniors cannot press Close on a
card; they are told to use Shadow. A files card goes out for client uploads. Clients: `council_enabled` main groups.

**Change.**

| What | Goes to today | Goes to after the change |
|---|---|---|
| New ticket | Senior | Intern(s) of the client only |
| Reminder: still pending from our side after 60 business minutes | Senior | Intern(s) only |
| Escalation: still not closed after 120 business minutes | Admins | Senior |
| Follow-up chase (our promise due, document not received) | Senior | Intern(s), then senior on escalation |
| Files uploaded | Senior | **Nothing** (card removed) |
| Client with no intern, or whose intern has not said hi to Shadow in Teams | | Senior gets what the intern would get (one card, not two, for a repeat ask) |
| Senior not reachable in Teams | Admins | Admins, with the full buttons |

- Interns and seniors can press **Close** and **Not a ticket** on their own cards (today only Admins can). Access is
  still checked against their own clients.
- "Not closed" means: still open, last message is the client's, and nobody pressed Start or Close. A team reply or the
  council's auto close stops the escalation, as today.
- Main groups only: all alerts already use `council_enabled`, which is now on only for main groups.

**Files.** `lib/teams/routing.ts` (interns already added), `lib/teams/notify.ts`, `lib/followups/job.ts`,
`lib/teams/bot.ts` (allow Close for intern and senior; setup text without "client files"), `lib/teams/cards.ts`.

**Decided.** Admins get no automatic cards, except when a client has no senior who can be reached. They use the dashboard.
Start, Reassign and Ping stay with Admins (Start would silence the escalation). Follow-up cards to the team keep only
Open in Shadow.

## 3. Main groups (tracked for tickets, client score and escalation)

36 active main groups. Sub-groups are collected for files and history only.

- **Ajith Kumar (14):** Ayurpet, BTS Enterprise, Debu Seth, Erathem Curios, Horizon Marketing, Interiors by Apricus
  Homes, KRRD, Leapmile - Korefi - Accounting Group, Leapmile - Payroll & Accounts Group, Leon Enterprises,
  Navaekadhasi Enterprises, Nyutech (Kiran), Sanjib, Think Industrial
- **Puneeth Kumar (10):** Amore Jayanagar, Azam <> AIA, Down The Rabbit Hole, Laundry Labs, Nalin, Nirved Medicals,
  Piyush, Prem Sah, SA Prem Narayan, Wander Cafe
- **Gayathri (5):** A and F Enterprises, Forelife Health Systems, Root Botanie, Wishtrailz, WoolWorth
- **Deeksha Shetty (4):** AJ Metalware, Bandorkar Hospitality, Rare You, Sverve Commercials
- **Prathiba (2):** RapidFix, Sahil
- **Harshit Jain (1):** Umang

**To confirm:** Leapmile has two sub-groups with tickets on: Accounting Group (agreed main group) and Payroll &
Accounts Group. Should Payroll & Accounts stay on or be turned off?

## 4. Automatic follow-up to the client when they have not replied (plan only)

**Goal.** When our team asked the client for something (a document, a confirmation, an answer) and the client has not
replied, Shadow sends a polite reminder in the client's main group from the same number, so the team does not chase
by hand.

**What exists.** The follow-ups job already finds our document asks ("please share the October bank statement") and
tracks them until the client sends them. Today it only reminds our senior in Teams. It does not find questions or
confirmations, and nothing goes to the client.

**Plan.**
1. Detect: extend the follow-ups extract from documents to questions and confirmations we are waiting on. Uses the
   existing `follow_ups` table; if a new `kind` value is needed, that is a schema change and comes for approval first.
2. Wait: first nudge after 2 business days with no client reply on it (Mon to Fri, 9:30 to 18:30 IST). Second nudge
   2 business days later. Then stop and alert the intern, then the senior (part 2 routing).
3. Message: AI-written, short and human, from approved patterns, naming the item. Example: "Hi, just a gentle reminder
   on the October bank statement. Please share it when you get a chance. Thank you." Rules: at most one nudge per day
   per group, never on Sunday or after hours, never for OTPs, passwords or payments, never if the client wrote in the
   last 24 hours, never if the team already chased it themselves.
4. Stop: a client reply or file that delivers it (existing `delivered` check), a team message about it, or the item is
   closed or cancelled.
5. Send: through the touches pipeline (same ledger, claim before send, kill switch, shadow first). 2-day shadow trial
   with notes to the intern and senior, then live for the 5 pilot clients, then all.
6. Eval before build: about 40 real asks from the 5 clients' last 90 days, marked by the team. Target: no nudge on an
   item the client already answered.

**Questions for the team.** Wait time (2 business days?), how many nudges (2?), questions and confirmations too or
documents only, and whether the nudge should name the person.

**Agreed and built (3 Dec 2026).** Documents only. Wait: 1 office hour (Mon to Fri, 9:30 to 18:30 IST) after our ask,
our last nudge or the team's own chase of the item; any client message in the group after that stops it. 2 nudges per
item, at most one message per group per day naming up to 3 items, then one Teams alert to the client's interns and
senior. Fixed frame, the model words only the item (`lib/touches/nudge-text.ts`, `nudge-phrase.ts`). Job
`/api/jobs/nudges` every 5 minutes, `NUDGES_MODE` off/shadow/live, ledger in settings `nudges_sent`, start time in
settings `touches_enabled.nudgesFrom`. No schema change. Still open: the team approves the 2 frame texts.

**Agreed dates (4 Dec 2026).** A client ETA on WhatsApp ("will send by Friday"), a team note in the group after a call
("As discussed, you'll share it by Friday"), or a request with a deadline moves the document's `follow_ups.due_at` to
that day, 19:00 IST (follow-ups job, one model call per message with a day or date word and an open request; eval
cases e01 to e12 in `lib/followups/eval-cases.ts`). The Extend button moves it too. While `due_at` is not the default
(2 business days after the ask), nudges and the alert wait until that date; then the 1 office hour wait starts from it,
and the ETA message no longer counts as a client response. The nudge count carries on (a nudge before the ETA counts).
Vague timing ("soon", "next week") sets no date: any client reply still stops the reminders. No schema change.

## Order

1. Part 3 (done, list above) and part 2 (alerts): small, no AI change.
2. Part 1 (meeting notes) with its eval.
3. Part 4 after the first touch goes live and the team answers the questions above.
