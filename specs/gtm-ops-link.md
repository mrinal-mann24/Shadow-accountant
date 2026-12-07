# Shadow GTM and Shadow Ops link

Status: approved and built 7 Dec 2026 (not yet committed; no real create done yet). Written 7 Dec 2026 from a read-only look at the code, Supabase VA and the GTM Sheet
code. Revised the same day: a Pilot lead now becomes an Ops client from GTM (Mrinal, 7 Dec: "whenever the client moves
to Pilot or Paid, make it a client in Ops"; new WhatsApp-group clients are added to Ops by hand today, not by the va-bot).

Change, 7 Dec 2026 (Mrinal: "no hard rules, we can move in the Kanban freely, it is my choice"): any card can move to
any column (the old "log ONBOARDED before Pilot" block is gone; the "Pilot, but ONBOARDED is not logged" note stays as
a reminder only), and any lead can be set up in Ops from its drawer, with the lead's GTM status as `deal_stage`. The
strip lists Pilot and Paid leads (Paid added 7 Dec) with no Ops client.

Change, 7 Dec 2026: a lead note in the GTM edit form can carry a type (Update, Call, Meeting) and its own date (today
by default, not in the future, at most 90 days back), so a call or meeting is noted under the day it happened.

## Goal

When a GTM lead reaches Pilot, Admin sets it up in Shadow Ops with one click from Shadow GTM: either link the Ops client
that already exists, or create it. The sales side (GTM) and the delivery side (Ops) then tell one story per customer:
lead, pilot, onboarded, live health.

Success:

1. Every Pilot lead not yet in Ops shows in a "Ready for Shadow Ops" strip in GTM.
2. "Set up in Ops" shows Ops clients with a similar name first, so an existing client is linked, not created twice.
3. With no match, Admin picks the accountant and Shadow creates the Ops client (stage Pilot, Active). It shows on the
   accountant's client list at once.
4. The lead card shows "In Shadow Ops" with start date, accountant, health and a link to the client page.
5. Admin adds the WhatsApp group to the new client later, on its client page, so messages start flowing.
6. When the client pays and HubSpot has the deal, the HubSpot sync does not create a second client (it already holds a
   deal whose name matches an existing client for review).

## What we found

| Finding | Detail |
| --- | --- |
| GTM data | The "Restaurant Neo CRM (master)" Google Sheet, read on every page load (`lib/gtm/source.ts`), written through a service account (`lib/gtm/google.ts`, `sheet-write.ts`). Shadow keeps no copy. |
| GTM stages | Yet to be connected, Introduction, Follow up, Intent verified, Evaluating, Demo conducted, Pilot, Parked, Discard. There is no Paid stage. |
| Ops clients | 111 in `clients`. 65 created by the HubSpot sync from paid VA deals, 46 added by hand (21 in the last 3 weeks). Every client has an accountant; all but 14 inactive ones have a WhatsApp group. |
| How Ops clients are made by hand | By the team, not the va-bot (confirmed 7 Dec). So a client created from GTM does not clash with ingestion. |
| Insert trigger | `trg_increment_va_count` on insert into `clients` bumps the accountant's client count, as for a hand-made client. |
| Overlap | Names differ: GTM Pilot "Amore Gelato" is Ops "Amore Jayanagar". So matching is suggested, never automatic. |
| No group yet | The health score job skips clients with no `whatsapp_group_id` (`lib/scoring/job.ts`); the council and touches work from messages, so a client with no group is simply quiet. |
| Paid | Paid VA deals come from HubSpot. `planDealPull` (`lib/hubspot/mapping.ts`) sends a deal whose name is similar to an existing client to "needs review" instead of creating one. So a GTM-made client is protected when it pays. |
| Who sees GTM | Admin and Engineer only (`lib/gtm/guard.ts`). |

## Design

### 1. The link (no schema change)

A `settings` row, key `gtm_ops_links`, value JSON, written with a compare-and-swap on the row's note (same as the
client scope and the touches ledger):

```json
{
  "links": {
    "<client_id>": { "lead": "<brand as in the Sheet>", "how": "created | linked", "by": "<email>", "at": "<ISO>", "loggedAt": "<ISO or null>" }
  },
  "notGtm": { "<client_id>": { "by": "<email>", "at": "<ISO>" } }
}
```

- Keyed by Ops `client_id`: one client has at most one lead. A lead may have several clients (a brand with two groups).
- The lead is stored by brand name, because Sheet rows move. `findLeadRow` re-finds a lead by name before every write.

Rejected: a new column on `clients` (schema change) or an Ops id column in Raghav's Sheet (changes his layout).

### 2. Ready for Shadow Ops

GTM home gets a strip, hidden when empty: leads with Status Pilot and no linked client. Each row: brand, Pilot since,
city, and the best Ops match if there is one ("looks like Amore Jayanagar", with Link).

Matching is a pure function: shared words after dropping "Pvt", "Ltd", "Foods", "Restaurant", city names and the like,
plus the HubSpot sync's `similarNames`. Up to 3 suggestions, newest clients first.

### 3. Set up in Ops (Admin only)

A dialog from the strip or the lead drawer:

1. **Already in Ops?** The suggestions, plus a search over all Ops clients. "Link this" saves the link.
2. **Or create:** client name (from the brand, editable), accountant (required, from active `vas`), city (from the lead
   when present). Shadow inserts into `clients`: `client_name`, `va_id`, `city`, `status` Active, `deal_stage` Pilot,
   `onboarding_date` today (IST), and any other column a hand-made client always has (checked against recent
   hand-made rows before building). Then it saves the link.
   - Before inserting, the server checks the name again against all clients (`similarNames`). A match is refused with
     "Ops already has <name>: link it instead", so two Admins or a stale page cannot make a twin.
   - One create per click; no bulk create.

Written only by server code through `lib/data`, Admin or Engineer, not while viewing as someone.

### 4. WhatsApp group on the Ops client page (Admin only)

A small "WhatsApp group" row on the client page for a client with no group: group id (as in Periskope, with or without
`@g.us`) and group name. The server refuses an id another client already has. This replaces the hand edit in Supabase
for new clients. Once it is set, messages, health score, council and the rest start as for any client.

### 5. In Shadow GTM

- **Lead card and drawer:** "In Shadow Ops since <date>", accountant, service and mood score (or "No WhatsApp group
  yet"), and a link to `/clients/<id>`. "Unlink" in the drawer for fixes (Admin). Unlink never deletes the Ops client.
- **"New in Ops"**: Ops clients made by hand since 1 Nov with no lead link show in the same strip with "Link to a lead"
  and "Not a GTM lead", so the existing pilots get linked once. Sub-groups (a client with a parent) are left out: they belong to
  their parent's lead.

### 6. The Sheet line

On create or link, one entry at the top of the lead's "Latest update" cell with the existing `logEntry` and
`prependUpdate`: `<date>: Set up in Shadow Ops as <client name> (accountant <name>).` Once per link (`loggedAt`). If the
Sheet write fails, the link and client stay, and the card shows "Not yet noted in the Sheet" with Retry. Never changes
Status or any other column.

### 7. Not doing

- **Creating clients without a click** (a job that turns every Pilot into a client). A wrong Status in the Sheet would
  make a real client for the wrong business, and duplicates are only caught by a person.
- **Paid from GTM.** The Sheet has no Paid stage; paid clients come from HubSpot as today. GTM only links them.
- **Changing the HubSpot sync.** Its name check already holds a matching deal for review.

## Failure cases

| Case | Behaviour |
| --- | --- |
| Ops already has a similar name | Create refused with the name; Admin links instead. |
| Two Admins create at once | The second create hits the name check and is refused. The link save uses compare-and-swap. |
| Client created, link save fails | The new client shows under "New in Ops" with the lead as its top match: one click links it. No twin. |
| Sheet not shared with the service account | Client and link saved, Sheet line pending with Retry. |
| Lead renamed or deleted in the Sheet | Card says "Lead not found in the Sheet"; the link stays; Admin relinks. |
| Pilot dropped (Parked or Discard) | Card shows it; Admin sets the Ops client Inactive as today. Shadow does not do it on its own. |
| WhatsApp group id already used | Refused with the other client's name. |
| Engineer viewing as someone | Read only (`ViewAsReadOnlyError`). |
| The client pays, HubSpot deal won | The sync holds the deal for review (similar name); Admin attaches the deal as today. |

## Build steps (each small, stopped after for review)

1. `lib/gtm/ops-link.ts`: link JSON parse and validate, Pilot leads not linked, name suggestions (pure). Tests,
   including Amore Gelato ranking Amore Jayanagar first.
2. `lib/data/gtm-ops.ts`: Admin-only reads (clients, `vas`, `client_scores`) and writes: link, unlink, not GTM, create
   client with the name check. Tests on the fake Supabase.
3. `lib/data` WhatsApp group set for a client with none, with the uniqueness check. Tests.
4. Server actions for GTM and the client page; the Sheet line after create or link. Tests: Senior Accountant refused,
   view as refused, Sheet failure keeps the client.
5. UI: GTM strip, dialog, lead card section; client page WhatsApp group row. Checked in the browser.
6. Lint, typecheck, tests, build; independent review; then link the existing pilots (Amore and others).

## Open questions

1. Raghav's OK for Shadow to add the "Set up in Shadow Ops" line to his Sheet.
2. Default `deal_stage` for a GTM client: "Pilot" (proposed). When it pays, the HubSpot review sets the paid stage.
3. Start date for "New in Ops": 1 Nov 2026 proposed.
4. Testing the create: there is no staging database. Proposed: the first create is on one real Pilot lead you choose,
   with you watching; if wrong, set it Inactive (no delete).
