# Pilot rollout: first 5 clients on Shadow (December 2026)

Status: plan, waiting for approval. Written 2 Dec 2026 from a read-only look at the code, va-bot and Supabase VA.
Nothing has been changed: no code, no database writes, no n8n edits, no Periskope changes.

Goal (Raghav's KRAs, 1 Dec 2026): all client collection and communication on Shadow. 5 clients in week 1, 10 in
week 2, all by end of December. Every client message gets 3 touches (acknowledgement, "X is handling this, update by
time", completion), the accountant gives an ETA from a Teams alert, and a daily EOD status from 2 Dec.

Owners used below: **Mrinal** (engineer, approvals in chat, Periskope / n8n / Vercel access), **Claude** (builds code
in this repo after approval, read-only checks), **Puneeth** and **Ajith** (senior accountants), **Smriti, Sofiya,
Elina** (interns), **Raghav** (manager, signs off client-facing wording), **IT** (Microsoft 365 / Teams admin).

## 1. Prerequisites per client (read-only check, 2 Dec 2026)

| | Ayurpet (D2C) | Navekadashi (F&B) | Ragnayor (F&B) | Down the Rabbit Hole (F&B) | Healthy Chef (F&B) |
| --- | --- | --- | --- | --- | --- |
| Shadow name | Ayurpet | Navaekadhasi Enterprises | Nalin | Down The Rabbit Hole | Piyush |
| Status / stage | Active, Payment Done | Active, Payment Done | Active, Payment Done | Active, Renewal Done | Active, Payment Done |
| WhatsApp group linked | Yes (+1 subgroup) | Yes (+13 subgroups) | Yes | Yes | Yes |
| Senior accountant | Ajith | Ajith | Puneeth | Puneeth | Puneeth |
| Intern (`team_members`) | Sofiya | Elina | Smriti | Smriti | Smriti |
| Council on | Yes (2 of 2 groups) | Yes (14 of 14 groups) | Yes | Yes | Yes |
| Messages, last 30 days (client / team) | 178 (75 / 103) | 3,167 (2,961 / 206) | 72 (24 / 48) | 114 (47 / 67) | 105 (55 / 50) |
| Days with messages (of 30) | 11 | 28 | 9 | 15 | 16 |
| Tickets opened, last 30 days / open now | 3 / 3 | 26 / 25 | 2 / 1 | 2 / 1 | 3 / 3 |
| Teams cards, last 7 days | 21 | 335 (243 are file cards, 0 clicked) | 5 | 7 | 6 |
| WhatsApp files to SharePoint, 30 days | 34 | 525 | 7 | 9 | 15 |
| Team replies from the senior's own number, 30 days | 0 | 0 | 0 | 0 | 0 |
| Team replies from the office number, 30 days | 97 of 103 | 135 of 159 | 37 of 48 | 57 of 67 | 40 of 50 |
| Senior has a Teams 1:1 chat with Shadow | Yes | Yes | Yes | Yes | Yes |
| Intern has Shadow login / Teams chat | No | No | No | No | No |
| In Suggested reply pilot (`reply_pilot_clients`) | No | No | No | No | No |
| Drive to SharePoint (n8n) | Live | Not set up | Not set up | Live | Not set up |
| Other collection | Not mapped yet | Gmail flow pending approval; Paytm, Rista planned (RDP); ICICI deferred | Client SharePoint / OneDrive link needed | Not mapped yet | Client SharePoint / OneDrive link needed |

What is **ready**: all 5 are active, linked to a group, have a senior accountant with a Teams chat, and the council
already makes tickets for them. Direction is right for these groups: every team reply in the last 30 days came from a
number already in the team list (`vas` or `team_whatsapp_numbers`), so nothing is counted as a client message by
mistake.

What is **missing**: interns have no Shadow access and get no Teams cards; there is no way to send a WhatsApp message
from Shadow (all three touches); the Teams card has a Start button but no ETA; office hours are still the old
Mon to Sat 10:00 to 19:00 in code (the agreed Mon to Fri 09:30 to 18:30 is not built, no `office_hours` setting);
there is no message type (query / question / compliance / data) anywhere; no daily report job.

Findings that change the plan:

1. **Navekadashi's 13 subgroups are the client's own store groups** (BR Parlours Admin, Sales, 10 Expenditure groups):
   2,961 client messages a month, store staff talking to each other ("store open", sale registers, deposits). An
   auto-acknowledgement there would spam the client. Touches must run in the **main group only** for Navekadashi.
   These groups already create most of the Teams noise (243 file cards in 7 days, none clicked).
2. **Seniors never reply from their own number in these groups**; interns use the office number (Puneeth's for
   Smriti, Ajith's for Sofiya and Elina). Decided 2 Dec 2026: the touches go out from the senior's **office
   number** (all 4 seniors have one; interns use it through WhatsApp Web).
3. Navekadashi has 25 open tickets from before launch. They will skew the first EOD numbers (see step 0.4).
4. The council is on for 74 clients today, not only the pilot. Touches must have their own per-client switch, never
   "council on".

## 2. Phase 0: decisions and approvals (2 Dec, before anything is built)

| # | Owner | Action | Risk | Verified by |
| --- | --- | --- | --- | --- |
| 0.1 | Mrinal, Raghav | Answer the open questions in section 10 (sending number, wording, scope, metric definitions) | Building on a guess means rework with clients watching | Answers recorded in this file |
| 0.2 | Mrinal | Approve or reject each proposal in section 9 (sending from Shadow, intern role, touch ledger, report kind) | Any of them unapproved blocks its phase only | Approval in chat, per proposal |
| 0.3 | Raghav | Sign off the 3 client message templates (section 6) in English, with Hindi only if a client writes in Hindi | Wrong tone in a client group is visible and hard to undo | Written OK in Teams |
| 0.4 | Mrinal | Pick the launch day. On that day set `COUNCIL_START_DATE` to it and close or wipe the pre-launch pilot tickets (as already planned for go-live). Wiping is a data change: SQL with rollback, approval first | Old open tickets would get touches or inflate the EOD numbers | Read-only count of open tickets for the 5 clients = 0 before launch |
| 0.5 | Puneeth, Ajith | Tell the 3 interns and the 5 clients what changes (clients: "you will now get a quick acknowledgement and an update time") | Clients confused by automated messages | Seniors confirm in Teams |

## 3. Phase 1: Periskope numbers (2 to 3 Dec)

Why: va-bot marks a message as ours when it comes from a phone connected to Periskope (`from_me`) or from a number in
the team list (`va-bot/db.py` `is_team_sender`, `is_team_number`). Shadow does the same at read time (`lib/team`).
To send touches from Shadow, the sending number must be connected in Periskope.

| # | Owner | Action | Risk | Verified by |
| --- | --- | --- | --- | --- |
| 1.1 | Mrinal | In Periskope, list the connected phones and check whether Puneeth's and Ajith's **office numbers** (the ones interns use, saved in `team_members.office_numbers`) are already connected. For week 2, also collect Gayathri's and Deeksha's office numbers: `team_members.office_numbers` holds only 2 today | None (read only) | Periskope phone list, names only in notes |
| 1.2 | Mrinal with Puneeth, Ajith | If not connected: connect each office number in Periskope (QR scan on the phone that holds the number). Periskope becomes one more linked device next to the interns' WhatsApp Web sessions | WhatsApp allows a limited number of linked devices per number (4 at the time of writing). If interns already use all of them, one session has to be removed first. Count the linked devices on the phone before scanning | Periskope shows the phone as connected; interns' WhatsApp Web still works |
| 1.2a | Interns, seniors | Rule from launch day: the interns keep replying from the office number as today. The touches come from the same number, so the client sees one sender | Interns might reply in the same minute the touch is sent | Shadow mode (4.6) shows any overlap before go-live |
| 1.3 | Mrinal | Check the connected number is a member of each pilot group (all 5 main groups; Navekadashi main group only) | Not in the group means sends fail | Periskope chat view per group |
| 1.4 | Mrinal | Make sure the number is in the team list: it must be in `vas.whatsapp_number` or `settings.team_whatsapp_numbers`. Today both office numbers already are. Any new number is a settings edit: approval first | A number not in the list makes its replies count as client messages until it is added | Read-only SQL: the number's last-10 digits are in the team set (Claude runs it, prints yes / no only) |
| 1.5 | Senior | Send one test message from the connected number in one group | None | Read-only SQL: the message is in `client_messages` with direction `outgoing` within 2 minutes |

## 4. Phase 2: intern access (3 to 4 Dec)

Today there are only 3 roles (`senior_accountant`, `admin`, `engineer`, `lib/auth/roles.ts`). A Senior Accountant
sees the clients where `clients.va_id` is theirs; interns are not in `vas`, so they have no access at all. Teams
cards go only to seniors and to Admin / Engineer (`lib/teams/routing.ts`). The intern to client map already exists
in the settings row `team_members` (8 interns, no emails filled in).

Recommended: a new `intern` role (needs approval, section 9, P2). An intern sees exactly the clients listed for them
in `team_members`, can work tickets and give ETAs, cannot reassign clients or see admin pages.

| # | Owner | Action | Risk | Verified by |
| --- | --- | --- | --- | --- |
| 2.1 | Puneeth, Ajith | Give the Microsoft login email of Smriti, Sofiya and Elina (only these 3 for the pilot) | Wrong email gives access to the wrong person | Seniors confirm the list |
| 2.2 | Mrinal | Add the 3 emails as `teams_email` in `settings.team_members` (data change, approval first, old value kept for rollback) | Settings typo breaks the team map for all 8 interns | Read-only SQL after: 3 interns with an email, JSON still parses |
| 2.3 | Claude | Build the `intern` role: role from `app_metadata.role = 'intern'`, client scope from `team_members` (client plus its subgroups), every `lib/data` function scoped by it, read-only for admin pages. Tests per role | A scope bug leaks other clients' data | Unit tests: intern sees only their clients; `npm run lint`, `typecheck`, `test`, `build` |
| 2.4 | Mrinal (as Admin) | Set the role for the 3 interns on `/admin/users` after their first Microsoft sign-in | None | Each intern signs in and sees only their clients (screenshot) |
| 2.5 | Claude | Route Teams cards for a client to its intern(s) as well as the senior (`lib/teams/routing.ts`) | Interns and seniors both click: double actions | Unit test: card for Ragnayor goes to Smriti and Puneeth; first click wins (existing claim rule) |
| 2.6 | IT, then each intern | Make sure the Shadow Teams app is available to the interns; each intern opens Shadow in Teams and types "hi" once so the bot stores the 1:1 chat | App not allowed for their accounts | `settings.teams_personal` has 3 more chats (count only) |

## 5. Phase 3: Teams alert with ETA (build 3 to 5 Dec)

Today: when the council opens a ticket, the senior gets a Teams card with **Start**, Close and "not a ticket";
reminders after 60 business minutes, escalation after 120. There is no ETA and no "who".

Change: the new-ticket card gets **"I'll take it"** with two inputs, **who** (the client's interns plus the senior,
from `team_members`) and **ETA** (choices: in 1 hour, today 1 PM, today 5 PM, tomorrow 12 PM, tomorrow 5 PM, or a
date and time). Submitting it records the ETA and triggers touch 2 (Phase 4). The ETA is stored as a `follow_ups`
row of kind `promise` with `due_at` = the ETA, so the existing follow-ups job already reminds before it and escalates
when it is missed (no schema change, to be confirmed in build: `source_message_id` must accept the client message).

| # | Owner | Action | Risk | Verified by |
| --- | --- | --- | --- | --- |
| 3.1 | Claude | Build `office_hours` (Mon to Fri 09:30 to 18:30, from the communication layer spec), read by `lib/metrics/business-time.ts`. Needs the settings row (data change, approval) | Saturday stops counting for every client's reminders, not only the pilot | Unit tests; dry run of `teams-notify` shows no Saturday reminders |
| 3.2 | Claude | Add "I'll take it" with who + ETA to the ticket card and the bot handler; save the ETA as a follow-up promise; card updates to "Smriti, by 5 PM today" | A double submit makes two promises | Unit tests (cards, bot); one submit per ticket enforced |
| 3.3 | Claude | Reminder at 30 office minutes with no ETA, breach card to the senior at 60 (spec thresholds) | More cards per day for seniors | Dry run on the last 7 days for the 5 clients: list of cards it would send |
| 3.4 | Claude | Navekadashi store groups: no ticket or reminder cards from the 12 BR Parlours groups; their files go into one daily files card instead of one card per upload | A real client question in a store group is missed | Ajith confirms the store groups never carry questions for us (Q4); dry run count drops from 335 to under 40 a week |
| 3.5 | Mrinal | Deploy, turn on for the 5 clients only, watch one day | Cards fail to send | `teams_notifications` rows with `action_by` set for at least one card per active client |

## 6. Phase 4: the 3 touches (build 4 to 8 Dec, shadow mode 8 to 9 Dec, live 10 Dec)

Sending a WhatsApp message from Shadow is new (today nothing in this repo sends; Suggested reply is copied by hand).
It needs approval (section 9, P1). Proposed: Shadow calls the Periskope send API server-side with a server-only key,
from the number chosen in Phase 1. va-bot is not changed: it captures our sent messages like any other team message.

Templates (fixed text, no AI writing to clients in V1; Raghav signs off in 0.3):

- **Touch 1, acknowledgement**: "Hi {first name}, thank you. We have received this and will update you shortly."
- **Touch 2, owner and ETA**: "{Intern name} from our team is working on this. You will have an update by {ETA}."
- **Touch 3a, done**: "This is done: {one line written by the accountant}. Please let us know if you need anything else."
- **Touch 3b, waiting on a dependency**: "We are waiting for {item} from {you / your bank / the portal} to complete this. We will continue as soon as it comes in."

| # | Owner | Action | Risk | Verified by |
| --- | --- | --- | --- | --- |
| 4.1 | Claude | Per-client switch `touches_enabled` (settings key, list of client ids) and a job name `touches` in `JOBS_WRITE_ONLY`. Both must be on to send | A forgotten switch sends to the wrong client | Unit test: client not in list, nothing sent |
| 4.2 | Claude | **Touch 1**: when the council opens a **new** ticket on a client message in a pilot client's **main group**, during office hours, and no team reply came after it, send touch 1 once per ticket. Outside office hours: send at the next opening only if still unanswered. Skip plain "ok", "thanks", emojis (the council already marks these no_action) | Council runs every 15 minutes, so the acknowledgement can be up to 15 minutes late; Raghav may want faster (Q3) | Unit tests per rule; dry run lists would-be touches for the last 7 days and Ajith / Puneeth mark each one right or wrong |
| 4.3 | Claude | **Touch 2**: sent when someone submits "I'll take it" with who + ETA in Teams (Phase 3) or in Shadow's ticket panel. The click is the human approval | Wrong ETA chosen in a hurry | Card shows the exact text before sending; unit tests |
| 4.4 | Claude | **Touch 3**: "Mark done" or "Waiting on" in Teams or Shadow. Before sending, the accountant ticks a short checklist: (1) the client's ask is fully answered or done, (2) the work is entered in the books / filed, (3) files are saved, (4) for "waiting": what is missing and from whom. Done closes the ticket; Waiting keeps it open with a `follow_ups` row of kind `document` | Closing too early | Send button stays disabled until the checklist is complete; unit tests |
| 4.5 | Claude | Keep our own touches out of the numbers: record each sent message id (Periskope returns the WhatsApp id, which va-bot stores as `dedup_hash`) in a touch ledger (section 9, P3). Reminders, "first reply" and the council treat touch 1 as an acknowledgement, not an answer | Without this, touch 1 stops every reminder and makes every first reply look instant | Unit test: a ticket with only touch 1 still gets the 30 / 60 minute cards |
| 4.6 | Mrinal | **Shadow mode, 2 office days**: sending stays off; each would-be touch is posted to the senior's Teams chat instead ("Would send to Ayurpet: ...") | None to clients | Seniors mark wrong ones; fix before going live. Target: 0 touches in store groups, under 1 in 10 marked wrong |
| 4.7 | Mrinal | Go live for 1 client first (Ragnayor, lowest volume), next day the other 4 | A bug reaches one client, not five | First day: every touch checked against the group by Puneeth |
| 4.8 | Mrinal | Kill switch: empty `touches_enabled` or remove `touches` from `JOBS_WRITE_ONLY` stops all sends within one run | None | Tested once in shadow mode |

## 7. Phase 5: collection to SharePoint (parallel, 2 to 12 Dec)

Every source for each client lands in that client's folder under SharePoint "VA Documents" `Client Files/`. Never
copy passwords from the VA_data_collection sheet; Playwright logins on the RDP use their own stored sessions.

| # | Owner | Client | Source | Action | Risk | Verified by |
| --- | --- | --- | --- | --- | --- | --- |
| 5.1 | Mrinal | All 5 | WhatsApp files | Live through va-bot. Check va-bot runs on an always-on machine, not a laptop that sleeps | Laptop sleep stops collection | Files for each client in the last 24 h in `document_uploads` and in the SharePoint folder |
| 5.2 | Mrinal, seniors | All 5 | Source list | Write each client's source list (bank, POS, marketplace, payroll, email, Drive) from the sheet, names only, into this file | A missed source means missed data at month end | Seniors confirm the list per client |
| 5.3 | Mrinal | Ayurpet, DTRH | Google Drive | Live (n8n `yshF9ho9UInnw5fx`, hourly). No change to that workflow | None | A new file in Drive shows in SharePoint within 1 hour |
| 5.4 | Mrinal | Navekadashi | Gmail to accounts@ | Approve the Client Senders row, then run flow `YqgSVJU0svdZuEhj` once by hand on one email | Wrong sender mapping files mail under another client | One email's attachments in the client's `Email/<date>/` folder |
| 5.5 | Mrinal | Navekadashi | Paytm, Rista | Playwright on the always-on RDP, daily download to the client folder (separate plan already in progress) | Session expiry; Rista access may need a paid plan | Daily file present for 3 days running |
| 5.6 | Mrinal, Ajith | Navekadashi | ICICI | Deferred (captcha). Interim: ask the client to set a scheduled e-statement to accounts@ so the Gmail flow picks it up | Client does not set it up | Statement arrives once |
| 5.7 | Mrinal, Puneeth | Ragnayor, Healthy Chef | Client SharePoint / OneDrive | Get the folder links and sharing; then a copy flow like Drive (new n8n flow, mapped before building, not the live Drive workflow) | Client shares the wrong folder | One file copied end to end |
| 5.8 | Claude | All 5 | Collection status | A read-only "last file per source" line per client for the EOD report | None | Matches SharePoint for 2 days |

## 8. Phase 6: daily EOD metric (manual from 2 Dec, automated by 5 Dec)

For the 5 clients, main groups only (Navekadashi store groups reported as one separate line):

- **Incoming messages by type**: query, question, compliance, data, plus "acknowledgement / other" (ok, thanks).
  Proposed definitions (Q5): **query** = asks for the status of our work ("is GST filed?"); **question** = asks for
  advice or an explanation; **compliance** = a filing, deadline, notice or registration (GST, TDS, ITR, ROC, PF);
  **data** = the client sends or asks about documents, statements, invoices, files (every file is data, no model).
- **Handled through Shadow**: tickets where someone acted in Shadow or Teams (Start / I'll take it / ETA / done /
  close / Suggested reply copied, or a touch sent).
- **Handled outside Shadow**: tickets our team answered on WhatsApp with no action in Shadow or Teams.
- **Not answered yet** at 18:30, and 3 touches done / pending, ETAs met / missed.

| # | Owner | Action | Risk | Verified by |
| --- | --- | --- | --- | --- |
| 6.1 | Claude, Mrinal | From 2 Dec: Claude runs a read-only SQL each evening (counts by client, files as data, Shadow / outside / unanswered from `conversations`, `teams_notifications`, `reply_suggestions`); Mrinal posts it to Raghav. Types split by hand-checked keywords until 6.2 | Keyword split is rough | Puneeth or Ajith checks one day's numbers by hand |
| 6.2 | Claude | Type classifier: one cheap model call per incoming main-group message at day end, results used only in the report (no column, like the ETA check in the communication layer spec). Eval first: 40 real messages labelled by a senior, target 90% agreement | Model cost; wrong labels | Eval script result; cost per day shown in job details |
| 6.3 | Claude | Report job `/api/jobs/eod-report`, Mon to Fri 18:45 IST, dry-run unless listed in `JOBS_WRITE_ONLY`, one Teams card to Raghav and the 2 seniors | Duplicate cards | Sent ledger (section 9, P4); dry run for 2 days matches 6.1 |

## 9. Proposals that need approval (none applied)

| # | Proposal | Why | Schema change | Rollback |
| --- | --- | --- | --- | --- |
| P1 | Shadow sends WhatsApp messages through the Periskope API (touches only, fixed templates, per-client switch, kill switch) | All 3 touches | No. New server-only env `PERISKOPE_API_KEY` (and the sending phone id). No new dependency (plain `fetch`) | Remove `touches` from `JOBS_WRITE_ONLY` |
| P2 | New role `intern`: clients from `settings.team_members`, Teams cards for their clients | Intern access | No (role lives in `app_metadata`). Code in `lib/auth`, `lib/data`, `lib/teams/routing.ts` | Remove the role from the 3 users; they lose access |
| P3 | Touch ledger. **Pilot**: settings key `touches_sent` (JSON, same pattern as `follow_ups_scan`). **At 10+ clients**: a table `client_touches` (ticket id, touch 1 / 2 / 3, WhatsApp message id, text, sent_by, sent_at, status) | Idempotency (never two acknowledgements) and keeping touches out of reply metrics | Pilot: no. Later: yes, new table | Pilot: delete the key. Later: `drop table client_touches` |
| P4 | Add `report` (and `touch`, if cards for touches are logged) to the `teams_notifications.kind` check, or keep a settings sent list `eod_reports_sent` | One EOD card per day | Yes if the check is changed (constraint only) | Put the old constraint back |
| P5 | Settings rows `office_hours` and `touches_enabled`, emails in `team_members` | Phases 2 to 4 | No (data in `settings`) | Delete the new keys; old `team_members` value kept |
| P6 | Close or wipe pre-launch pilot tickets on launch day | Clean start | No (data change) | Export first; restore from the export |

## 10. Open questions for Mrinal

1. **Sending number: decided 2 Dec 2026.** Touches go from the senior accountant's **office number**. All 4 seniors
   have one, and their interns use it through WhatsApp Web. Still to check in step 1.1: is each office number
   already connected in Periskope?
2. Touch 1 for every new ticket, or only for messages that ask something (not files sent with no text)? Recommended:
   new tickets only, files with no question get no acknowledgement.
3. Is up to 15 minutes acceptable for the acknowledgement (council cadence)? If not, the council can run every 5
   minutes for the 5 pilot clients only (more model calls).
4. Navekadashi: confirm with Ajith that the 12 BR Parlours store groups never carry questions for our team, so they get
   no touches and no ticket cards (files still collected). Is "NEE Accounts" (one sender, loan interest notes) a
   client group or the client's own log?
5. Message type definitions (query / question / compliance / data): OK as written in section 8?
6. Who receives the EOD: Raghav only, or Raghav plus both seniors? Time 18:45 IST OK?
7. Healthy Chef and Ragnayor: who asks the client for the SharePoint / OneDrive folder link, and by when?
8. Launch day for live touches: 10 Dec (after 2 days of shadow mode) OK, given week 2 adds 5 more clients?

## Not verified in this plan

- Periskope connected phones and group membership (no Periskope call made).
- SharePoint folder names for Navekadashi, Ragnayor and Healthy Chef.
- Whether `follow_ups.source_message_id` accepts the ETA case without change (checked in build, step 3.2).
- Message type volumes: the 30-day counts are totals; the type split needs the classifier or a hand check.
