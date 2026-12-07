# Shadow GTM and Shadow Ops link

Status: plan, waiting for approval. Written 7 Dec 2026 from a read-only look at the code, Supabase VA and the GTM Sheet code.

## Goal

When a client is created in Shadow Ops, the GTM lead it came from shows it, and Raghav's Sheet records it. The sales
side (GTM) and the delivery side (Ops) then tell one story per customer: lead, pilot, onboarded, then live health.

Success:

1. Every Ops client that came from a GTM lead is linked to that lead, by Admin, once.
2. The GTM lead card shows "Live in Shadow Ops" with start date, accountant, health and a link to the client page.
3. The lead's "Latest update" in the Sheet gets one line, "Onboarded in Shadow Ops", once per link.
4. A new Ops client with no link shows in GTM as "New in Ops" until Admin links it or marks it "Not a GTM lead".

## What we found

| Finding | Detail |
| --- | --- |
| GTM data | The "Restaurant Neo CRM (master)" Google Sheet, read on every page load (`lib/gtm/source.ts`), written through a service account (`lib/gtm/google.ts`, `sheet-write.ts`). Shadow keeps no copy. |
| GTM stages | Yet to be connected, Introduction, Follow up, Intent verified, Evaluating, Demo conducted, Pilot, Parked, Discard. There is no Paying stage. "Onboarded" is read from the log notes (`onboardedOf` in `sheet-read.ts`). |
| Ops clients | 111 in `clients`: 65 created by the HubSpot sync from paid VA deals (`lib/hubspot/sync.ts`), 46 added outside HubSpot. 23 were created in the last 30 days. |
| Overlap | Real, but names differ. GTM Pilot lead "Amore Gelato" is Ops client "Amore Jayanagar" (created 24 Nov, not from HubSpot). Exact name matching would miss it. |
| Health | `client_scores` (service_score, mood_score, open_issues, computed_at), one row per client. |
| Accountant | `clients.va_id` to `vas`. |
| Who sees GTM | Admin and Engineer only (`lib/gtm/guard.ts`). |

## Design

### 1. The link (no schema change)

A `settings` row, key `gtm_ops_links`, value JSON:

```json
{
  "version": 1,
  "links": {
    "<client_id>": { "lead": "<brand as in the Sheet>", "linkedBy": "<email>", "linkedAt": "<ISO>", "loggedAt": "<ISO or null>" }
  },
  "notGtm": { "<client_id>": { "by": "<email>", "at": "<ISO>" } }
}
```

- Keyed by Ops `client_id`, so one client has at most one lead. A lead may have several clients (a brand with two
  WhatsApp groups or outlets, for example a parent and sub group).
- The lead is stored by brand name, because Sheet row numbers move. `findLeadRow` already re-finds a lead by name
  before every write.
- Same pattern as `touches_enabled` and `nudges_sent`. Written only by server code through `lib/data`, never by the browser.

Rejected: a new column on `clients` (schema change), or an Ops client id column in Raghav's Sheet (changes his Sheet's
layout; can be added later if he wants it).

### 2. Suggesting the match

For each unlinked, unmarked Ops client created on or after the start date (proposed 1 Nov 2026), GTM suggests up to 3
leads by name likeness: shared words after dropping "Pvt", "Ltd", "Enterprises", "Foods", city names and the like,
with Pilot and Demo conducted leads ranked first. Pure function, unit tested. The suggestion is never applied on its own:
Admin clicks to link. A wrong automatic link would put a wrong line in Raghav's Sheet.

### 3. In Shadow GTM

- **Lead card and drawer:** "Live in Shadow Ops since <onboarding_date or created_at>", accountant name, service and mood
  score with the date computed, open issues, and a link to `/clients/<id>`. Several clients: one row each.
- **"New in Ops" strip** on the GTM home: unlinked new clients, each with its suggestions, a lead search box, "Link" and
  "Not a GTM lead". Empty strip: hidden.
- **Lead drawer:** "Link an Ops client" search, and "Unlink" (Admin), for fixes.
- Ops data comes through a new `lib/data` function that takes the signed-in user and checks Admin or Engineer, the same
  rule as GTM. It reads only `clients` (id, name, created_at, onboarding_date, va_id, status), `vas` (name) and
  `client_scores`.

### 4. The Sheet line

On link, the server writes one entry at the top of the lead's "Latest update" cell, using the existing `logEntry` and
`prependUpdate`: `<date>: Onboarded in Shadow Ops as <client name> (accountant <name>).` Then it sets `loggedAt`.

- Once per link: skipped when `loggedAt` is set. Unlink and relink does not write a second line unless the client changed.
- If the Sheet write fails (not shared with the service account, lead renamed or deleted), the link is still saved, and
  the card shows "Not yet noted in the Sheet" with a Retry button. Nothing is lost.
- Never changes Status or any other column. Moving a lead to a Paying stage is Raghav's call (open question 2).

### 5. Not doing

- **Creating Ops clients from GTM.** The HubSpot sync already creates clients from paid deals; a second creator would
  make duplicates. Clients keep being created the way they are today.
- **Pushing Ops data into Sheet columns** (health, accountant). The card reads it live instead, so the Sheet never goes stale.
- **A scheduled job.** Linking is a person's click, and the Sheet line is written at that moment. A job can come later if
  Admin wants lines written without a click.

## Failure cases

| Case | Behaviour |
| --- | --- |
| Sheet not shared with the service account | Link saved, line pending, Retry shown. GTM already shows this setup error. |
| Lead renamed or deleted in the Sheet | Card shows "Lead not found in the Sheet", the link stays; Admin relinks. |
| Two Admins link the same client at once | Read, change, write of the settings row with a version check; the second save is refused with "Refresh and try again". |
| Client later Inactive | Card shows "Inactive in Shadow Ops". No Sheet write. |
| Engineer viewing as a Senior Accountant | Read only, as everywhere in Shadow (`ViewAsReadOnlyError`). |

## Build steps (each one small, stopped after for review)

1. `lib/gtm/ops-link.ts`: link store types, parse and validate the settings JSON, name suggestion (pure). Tests.
2. `lib/data/gtm-ops.ts`: scoped reads of new clients, linked clients with accountant and scores; link, unlink and
   "Not a GTM lead" writes with the version check. Tests with a fake store.
3. `app/api/gtm/link/route.ts`: POST link or unlink, Admin only, then the Sheet line through `sheet-write`. Tests.
4. UI: lead card badge, drawer section, "New in Ops" strip (`components/gtm/*`). Checked in the browser.
5. Lint, typecheck, tests, build; independent review; then link the existing overlaps (Amore and any others) by hand.

## Checks

- Unit tests for parsing, suggestions (Amore Gelato to Amore Jayanagar must rank first), once-only logging and the
  version check.
- Route tests: Senior Accountant refused, view-as refused, Sheet failure keeps the link.
- Browser check of the strip, the card and the Sheet line on a test lead in the Sheet.

## Open questions

1. Raghav's OK for Shadow to add the "Onboarded in Shadow Ops" line to his Sheet.
2. Should GTM get a "Paying" or "Live" stage, set when a client is linked? Today the Sheet has none ("There is no Paying
   stage yet"). Default in this spec: no stage change.
3. Start date for "New in Ops": 1 Nov 2026 proposed, so older clients do not flood the strip.
4. The Sheet must be shared with the service account as Editor (needed for every GTM write anyway).
