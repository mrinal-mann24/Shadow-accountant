# Follow-ups: closing on confirmation, duplicates, meeting notes, test client

Status: built 9 Dec 2026, behind the existing follow-ups job switch (`JOBS_WRITE_ONLY` lists `follow-ups`). No schema change.

## Problem

A check on 9 Dec 2026 of 47 overdue follow-ups found about 52% were not real open work:

- **Already done, never closed.** The client's "Done" was dropped as an acknowledgement before any check
  (`isAckOnly`: done, received, ok). "Shared already", "Email sent", "already on Drive", "recorded" were checked
  against open requests with the message text alone, and the delivery prompt needs the text to clearly be the item,
  so nothing closed. Promises (our commitments) closed only from our own outgoing text, so a client "Done" after we
  sent a QR code image left the promise open and later "missed". A client zip with a numeric name sent right after
  "can you share the Tally backup?" closed nothing.
- **Duplicates.** Paraphrases of one ask stayed as two items: "HDFC statement 23-30 Nov" and "bank statement 23 to
  30 Nov" (word overlap 0.375), two TDS challan items 2 minutes apart (0.5), "Purchase invoices" asked twice.
- **Not a real ask.** Pasted meeting notes ("Key action items: identify and collect missing bills from the Drive,
  share invoices needing lot bifurcation with the client") became document requests to the client, though they are
  our own work.
- **Test client.** The test client ("Test <> VA Automations") was scanned like a real client.

## Rules

### 1. Client confirmation (`lib/followups/prefilter.ts`, `lib/followups/confirm.ts`, `lib/followups/job.ts`)

- `isClientConfirmation(body)`: a confirm word and no negative (not, no, nahi, pending, yet, will, tomorrow, later,
  please, kindly, can you, need, missing, n't, havent, didnt, nothing, maybe, shayad, kya ...) and no "?". The
  "[File shared: name]" tag va-bot adds is ignored (only the caption counts). Confirm words come in three kinds:
  - delivery (done, sent, shared, uploaded, emailed, mailed, already, recorded, ho gaya, bhej diya, bhej diye,
    kar diya, de diya and spelling variants): the only words the rule may act on;
  - soft delivery (submitted, forwarded, completed, updated, on drive, on mail): model only;
  - receipt (received, recd, got it, mil gaya): in Indian WhatsApp "Got it" / "Received sir" mean "I saw your
    message", not "I sent it". They never refer to a document request (not even through the model: the safer
    choice, since a client cannot "receive" its own document); they may close our promise through the model only.
- Evaluated for client (incoming) messages **before** the acknowledgement drop, so "Done" is not lost.
- `isBareConfirmation(body)`: a confirmation made only of confirm words, acknowledgement words and filler (no
  document named): "Done", "Sent sir", "Email sent", "Shared already", "already on Drive".
- Which open items it can refer to (`planConfirmation`), promises and documents, source before the message:
  1. same `conversation_id` as the message, when it has one and an open item shares it; else
  2. the items asked in the latest team message in the recent context (12 messages) that is the source of an open
     item, among items with no conversation or the same one. Items of another conversation are never candidates.
- **Rule (no model call)** only when: exactly one candidate, it is a document request, the message is a bare
  confirmation with a delivery word and no receipt word (`isRuleConfirmation`), the request is at most 7 days old,
  and, in both cases 1 and 2, the request is found in the context and is our last team message before the
  confirmation (a "Done" to a later payment ask in the same thread is not about the request). With no context at all
  nothing is decided. Resolved `status 'done'`, `resolved_by 'ai: client confirmed'`, `resolved_message_id` = the
  confirmation.
- **Model** otherwise: `ai.delivered` with `from: 'client'` and `context` = the chat from the request to the
  confirmation (at most 8 messages). New prompt rules: a bare confirmation delivers what the latest team request
  asked for (even with "working on it" in between); a confirmation that names something delivers only that; the
  client's "Done / Received / Got it / Thanks" right after we sent the promised thing delivers that promise; never on
  a question, a negative or a future promise. Same `resolved_by`.
- After that, a non-bare message still gets the plain delivery check (no context) for the other open documents,
  then the repeat-ask and ETA checks as before. A bare confirmation or an acknowledgement stops there.

### 2. Client file sent as a reply (`fileReplyRequest`)

A client file within 6 messages after a team request that sourced an open document is read with that request as
context. New prompt rule: a generic or numeric file name delivers the requested item only when the request asked for
one thing and the file type fits (.zip/.tbk/.001 for a Tally backup; .pdf/.xls/.xlsx/.csv for a statement, register
or report; .jpg/.png/.pdf for a bill or invoice copy). Also: "Tally backup" and "Tally data" are the same
deliverable; a month statement delivers a request for part of that month.

### 3. Duplicates (`lib/followups/dedupe.ts`)

- Normalisation: plural to singular, month names to a short form, ordinals and ranges split ("23rd-30th" to 23 30),
  leading zeros dropped, a few synonyms (stmt to statement, bill to invoice, cc to credit card), filler words
  (please, share, uploaded, drive, month ...).
- Quarters and return codes are joined before the overlap: "Quarter 2", "Q-2" to q2; "GSTR-3B", "GSTR 1" to gstr3b,
  gstr1.
- Same item when: same normalised text; or no conflict and Jaccard at least 0.6, or at least **0.45 when both items
  have the same non-null `conversation_id` and at most one word is swapped** (the smaller of the two leftover word
  sets has at most one word); or, for document requests only, one item's words (two or more) all inside the other's
  with no extra number, bank or type ("Purchase invoices" and "Purchase invoices August to December").
- Never the same when both name a month, a bank or a type and share none of that kind (October vs November, Kotak vs
  HDFC, card vs bank, sale vs purchase, current vs savings account, advance vs professional tax); when each names a
  number or code the other lacks (any word with a digit: FY 2019-20 vs 21-22, Q2 vs Q3, GSTR-1 vs GSTR-3B, Form 16 vs
  16A); when each has a name or type the other lacks, at any overlap (a capitalised word that is not a month or a
  common trade word: Brightline vs Northwind); or when only one names a bank, they share no month or number and are
  in different conversations ("Bank statement" vs "Bandhan bank statement").
- `OpenItem` now carries `conversation_id` (never shown to the model).

### 4. Meeting notes (`looksLikeMeetingNotes`, team prompt)

- Prefilter: at least 250 characters, a notes header (MOM, minutes of meeting, meeting notes, action items, action
  points, discussion points, points discussed, key takeaways, next steps, agenda) and at least 3 non-empty lines.
- Such a message is extracted with `{ meetingNotes: true }`: a note in the prompt says only lines explicitly asking
  the client to send something are document requests. The team system prompt also says our own work is never a
  document request, in any message. Promises are extracted as before.

### 5. Test client

`store.pilotClients()` drops `isTestClient` ids (`lib/test-clients.ts`), so the job never scans or creates items for
them, and `store.alertCandidates()` drops them too, so rows created before that rule never get Teams chase cards.
Home leaves them out of the Follow-ups due card and counts. `lib/data/followups.ts` (the listing) is not changed.

## Inputs and expected outputs

| Input | Expected |
| --- | --- |
| Client "Done" / "Shared already" / "bhej diya", one open request, our last message in the thread | closed by the rule, no model call |
| Client "Got it" / "Received sir" / "ok got it" after a document request | nothing, no model call |
| Client "Done" after a later payment ask in the same thread as an open request | model with the request; nothing closed |
| Client "Sent" after our request for four registers | model with the request; all four closed |
| Client "the invoices are already on the drive" after "bank statement and invoices" | model; invoices closed, statement open |
| Client "Done" after we sent the promised QR image (two promises in the thread) | model; the QR promise closed only |
| Client numeric .zip right after "share the Tally backup?" | model with the request; closed |
| Team "sharing the Tally backup" with an open "Share Tally data" promise | closed (plain check) |
| "Done?", "Not yet", "Will send tomorrow", "Which statement?", "Not uploaded yet" | nothing closed |
| "Done" in a thread other than the open request's | nothing, no model call |
| "done" with two open requests and a later payment ask | model; nothing closed |
| Pasted minutes listing our action items | no document requests |

## Failure cases

- Model error: thrown to the job, which stops that client for the run and retries (existing behaviour).
- The rule can close a request the client did not mean when a single request is open in the thread and the client
  says "Done" about something else in the same thread. Limits: bare confirmation only, request at most 7 days old,
  same thread or our last message. The row keeps `resolved_by` and `resolved_message_id`, so such closes can be
  listed and checked.
- `conversation_id` on items can be null or stale (set by the council after the scan): case 2 handles null; a stale
  different id makes the item not a candidate (it stays open, the safe side).
- One extra `contextBefore` read per client confirmation and per client file with open requests.
- The UI (`components/accountant/follow-ups.tsx`) shows "by ai: client confirmed" for the new `resolved_by`, since it
  only maps exactly `'ai'` to "closed automatically". That file is owned elsewhere: suggest `startsWith('ai')`.

## Eval

- Cases: `lib/followups/closing-cases.ts`, built from the 9 Dec sample with made-up names and paraphrased text:
  11 already done, 20 still open (incl. "Got it" / "Received" after a document request, "Done" after a later payment
  ask in the same thread, and negatives such as "havent sent", "ho gaya kya", "maybe sent"), 27 duplicate pairs,
  5 meeting-notes bodies, 2 meeting-notes extraction cases.
- Deterministic (Vitest, no model): `lib/followups/closing-eval.test.ts` (routing, rule closes, no rule close on a
  still-open case, every expected close reaches the model, context present, prefilter lists, duplicates, notes,
  prompt rendering) plus job tests in `lib/followups/job.test.ts` ("client confirmations close follow-ups").
- Live model: `npx tsx --conditions=react-server --env-file=.env.local scripts/followups-closing-eval.ts`
  (`--only closing|notes`, `--slot A|B`). Reports closes right, false closes and missed closes.
- 9 Dec 2026 on slot A: two final runs 21/21 closing cases, 15/15 closes, 0 false closes; notes 2/2. The existing
  `scripts/followups-eval.ts` delivery (18/18) and team (36/36) sets still pass.

## Rollback

Code only, no data or schema change. Revert the files below (or the commit); items already closed by the new rules
keep `resolved_by = 'ai: client confirmed'` and can be found and reopened with a read of that value if needed.
To stop writes at once without a deploy, remove `follow-ups` from `JOBS_WRITE_ONLY`.

Files: `lib/followups/{prefilter,confirm,dedupe,job,prompt,extract,store,types,closing-cases}.ts`, tests
`lib/followups/{closing-eval,job,store}.test.ts`, `scripts/followups-closing-eval.ts`.

## Our own delivery right after a promise (22 Dec 2026)

Home showed kept promises as missed: the backup sent as `010001.zip`, a payment QR sent as a photo, "GSTR-3B filled for
November" four minutes after "will proceed with filing". Our message was checked without the promise it followed.

- Our message or file within 6 messages of an open promise is now read with the chat from the latest such promise on
  (`promiseContext`, `from: 'team_sent'`). The extra rules (`TEAM_SENT_NOTE`) go in the prompt only for these checks.
- A photo with no words is read this way only when an image was promised (QR code, screenshot, photo, scan).
- Work needs words that say it is done, and the period must match.
- Not covered: a promise kept more than 6 messages later under a generic name, and items already missed before this change
  (their messages are not read again). The team marks those done.
- Cases c40 to c42 and n40 to n46 in `lib/followups/closing-cases.ts`.
