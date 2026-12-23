# Raise invoice V1

Status: built 9 Dec 2026 (approved in chat: "Approve, build it").

## Goal

Interns, Senior Accountants and Admins can ask for an invoice for a client from the Shadow client page: pick the
invoice date, enter the amount, add an optional note. The request shows up in the Payment Automation admin page, in a
new "Invoice requests" tab, where billing picks it up. V1 only carries the request across; creating the Zoho quote,
the Razorpay link and the WhatsApp message from it is the next step.

## Flow

1. Client page header: "Raise invoice" (outline button next to "Ask Shadow"). Shown to `senior_accountant`, `intern`
   and `admin`, never while an engineer is using "view as".
2. Dialog: invoice date (defaults to today, IST), amount in rupees before GST (Indian grouping and up to 2 decimals
   accepted), note (optional, up to 500 characters).
3. Server action `raiseInvoiceAction` calls `lib/data` `raiseInvoiceRequest(user, clientId, values)`, which:
   - refuses engineers and view as (`assertCanMutate`);
   - checks the values (date within a year of today, amount above 0 and up to ₹1 crore);
   - checks the client is in the user's scope (missing and out of scope look the same);
   - finds the HubSpot deal id: the client's own, else its parent group's (sub-groups have none);
     no deal means a clear "Ask an admin to link it" message;
   - refuses a second **pending** request with the same client, date and amount;
   - inserts one `invoice_requests` row with status `pending`.
4. Payment Automation `GET /admin/pricing/deals` returns `invoiceRequests` (newest 200 with the client name);
   the "Invoice requests" tab lists them, filtered Pending | All, with the pending count on the tab.

## Data

`public.invoice_requests` (migration: `supabase/applied/2026-12-09-invoice-requests.sql`). RLS on, no policies:
Shadow writes and Payment Automation reads, both with the service role. Columns: `client_id`, `hubspot_deal_id`,
`invoice_date`, `amount`, `note`, `requested_by_email`, `requested_by_name`, `status` (`pending` | `done` |
`rejected`), `created_at`, `updated_at`.

## Not in V1

- Turning a request into a one-time quote in Payment Automation, and setting `status` to `done` or `rejected`.
- Showing past requests on the Shadow client page, or telling the requester when it was sent.
- GST handling beyond "amount before GST" (Payment Automation adds GST as it does for one-time quotes).
