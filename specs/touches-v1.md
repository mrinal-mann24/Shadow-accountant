# Touches V1: first touch and holding reply on WhatsApp

Status: approved 3 Dec 2026 (rules and wording by the seniors and interns; edge cases and scope by Mrinal).
Pilot clients (main groups only): Ayurpet, Navekadashi, Ragnayor, Down the Rabbit Hole, Healthy Chef.
Contracts: `lib/touches/types.ts`, `lib/touches/templates.ts` (exact approved texts, office hours, `isAutoTouchText`).

## What it does

1. **First touch.** When a client sends a query, question, compliance item or document in their main WhatsApp group,
   and no human team reply comes within **5 minutes**, Shadow sends one acknowledgement in the group. Office hours
   (Mon to Fri, 9:30 to 18:30 IST, decided at send time): a message per type. Outside office hours: one message for
   all types, except Mon to Fri before 9:30, which says "once we are in office" (10 Dec 2026). Texts in
   `templates.ts`. Never for OTPs, ok / thanks / greetings, forwarded GST portal or bank messages, client staff chat,
   call or meeting logistics ("please add me", "are you joining"), or a client message within **30 minutes** of a
   human team message (was 15 until 10 Dec 2026: Down The Rabbit Hole got "Will check and revert back shortly" for
   "Please add me" 17 minutes after our team shared a call link).
2. **Holding reply.** After a first touch, if the client adds another query, question, compliance item or document and
   no human team reply comes within 5 minutes of it, Shadow sends one short human-sounding holding reply. Once per ask.
   "Noted." is only for documents; a query, question or compliance item gets the first-touch text (29 Dec 2026:
   Ayurpet asked a question on 25 Dec and got "Noted.").
3. **Team reply stops the bot.** Any human team message in the group ends the ask: no more automatic messages for it.
   Closing the ticket stays with the ticket council (it closes when the team's reply answers the ask). No change there.

An **ask** is the run of client messages since the last human team message in that group; its id is the id of its
first client message. At most one first touch and one holding reply per ask. A first touch goes to the first
qualifying message of the ask, but a document gives way to a query, question or compliance item sent after it: the
reply is then for the ask, once that has waited 5 minutes (29 Dec 2026: Navekadashi sent a photo and a question about
it one second later, and got "Thank you."). While a later message, or one up
to 10 minutes before the document, has no label, or the client writes again just before sending, no "Thank you" is sent. Nothing is sent for a client message older than 2 hours (`MAX_AGE_MS`) or older than
`touches_enabled.enabledAt`.

## Our own messages coming back

va-bot saves every message in the group, including ours, from the office number (team number, so "outgoing").
`isAutoTouchText(body)` recognises them. Everywhere the code decides "the team replied" (ticket council
`last_message_direction` and its reply checks, Teams reminder `repliedTickets`, first-reply metrics, follow-ups), an
automatic touch must NOT count as a human team reply. The council does not vote on them.

## Modes and switches (fail closed)

- `TOUCHES_MODE` env: `off` (default, also any unknown value) / `shadow` / `live`.
- Writes (ledger, sending) only when `jobsWriteEnabled('touches')`. Otherwise a dry run that reports the plan.
- `shadow`: the would-be WhatsApp text is posted to the client's senior accountant's Teams 1:1 (or their linked
  channel) and to the 1:1 chat of each intern assigned to the client (3 Dec 2026) as a short note: client name, the client message (masked), and the text that would be sent. Nothing goes
  to WhatsApp. This is the 2-day trial.
- `live`: Periskope `POST https://api.periskope.app/v1/message/send`, headers `Authorization: Bearer
  PERISKOPE_API_KEY`, `x-phone: <senior's office number, digits with country code 91>`, body
  `{ "chat_id": "<clients.whatsapp_group_id>@g.us", "message": "<text>" }`. Response has `unique_id`.
  The office number comes from settings `team_members.office_numbers` where `senior_va_id = clients.va_id`.
  If `PERISKOPE_SEND_PHONE` is set (3 Dec 2026: the pilot sends from one number connected in Periskope), that one number
  is used for every client instead. Set but invalid: live sending stops.
- Enabled clients: settings `touches_enabled` = `{"clientIds": [...], "enabledAt": "<ISO>"}`. Missing or bad row:
  no client is enabled. Subgroups are separate client ids and are not listed.
- Kill switch: set `TOUCHES_MODE=off`, or remove `touches` from `JOBS_WRITE_ONLY`, or empty `clientIds`.

## Idempotency (no duplicate messages)

Ledger in settings `touches_sent` (`Ledger` type). For each touch: write the ledger entry with status `claimed`
FIRST (compare-and-swap: update only if the stored value is unchanged since it was read; on a lost race, skip this
run), then send, then record `sent` / `shadow` / `failed`. A claimed entry is never sent again, even if the send
failed (a missed message is preferred over a duplicate). Prune entries older than 14 days on write. At most
`MAX_SENDS_PER_RUN` sends per run.

## Classification

Rules first (pure): file with no caption = data; OTP / bare code = otp; ok / thanks / greeting / emoji = ack;
forwarded GST portal or bank notification ("filed successfully", "ARN", "Dear Taxpayer", "GSTN", bank debit / credit
alerts) = other. Everything else: one model call per batch (OPENROUTER_MODEL_A, temperature 0) with the 5 earlier
messages as context (2 until 10 Dec 2026; client and human team messages only, none over 2 hours older), text masked with `lib/ai/redact` first, message text fenced and treated as untrusted data.
Model failure: the message stays unlabelled and gets no touch this run (retried next run while young enough).
3 Dec 2026 (live): a client text reply that answers, confirms, explains or disputes something our team asked or raised
("Seperate revenue stream", "The CS made that payment on our behalf") is ack: no touch, the team is already in that
conversation. It gets a touch only if it also asks something new. A file sent in reply is still data. Each earlier
message given to the model starts with "Our team:" or "Client:" so it can tell an answer to us from a client's own ask.
Eval before switching on: `scripts/touches-eval.ts`, cases from the team-approved review sheet (local file in
`exports/`, never committed). Target: no "No" example gets a touch; at least 90% agreement on the rest.

## Job

`/api/jobs/touches`, cron every minute, `CRON_SECRET`, `maxDuration` 60. Reads enabled clients, their main-group
messages from the last 24 hours (so an open ask keeps its ledger entry), team numbers, ledger; labels a client message only in the 10 minutes after its 5-minute wait (once, early); plans; re-checks for a human team reply just before claiming; claims; sends. In live mode, touches recorded during the shadow trial are ignored. Returns
the usual `JobResult` with `details` listing every planned / sent / skipped touch (no phone numbers).

## Not in V1

Second touch (Teams "I'll take it" with person and ETA) and final touch (done / waiting with checklist). Holidays.
Using Periskope `reply_to` to quote the client message.
