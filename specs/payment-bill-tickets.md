# Payment bill tickets

Status: built 8 Dec 2026. Read side live on deploy; closing needs the council job in write mode.

## Problem

The Payment Automation service posts each monthly bill in the client's WhatsApp group (quote PDF such as
QT-000628 and a Razorpay link). The ticket council opens a ticket from that message. When the client replied
"Acknowledged", Shadow put the ticket under Waiting on us with SLA breached, although nothing was owed by our team:
the client still had to pay.

## Rule

- A **bill ticket** is a ticket our side opened (`opened_by = outgoing`) whose opening message (same time as
  `opened_at`) carries a Razorpay link that `renewal_jobs` knows. The link is unique per bill and only the Payment
  Automation posts it. A quote number alone does not count (an accountant may mention one in a work message).
- **Unpaid** (`renewal_jobs.paid_at` and `payment_date` both empty): it is the client's turn, whoever spoke last.
  No waiting clock, no SLA breach, chip "Payment pending, QT-...".
- **Paid**: the council job closes the ticket at the payment time (`paid_at`, else `payment_date` at midnight IST).
  Label "Closed, payment received". Not closed when the client wrote after paying (`details.bills.paidButClientWrote`):
  that is a new question for the team, and normal rules apply.
- No Teams "client waiting" reminder and no Suggested reply on an unpaid bill.

## Where

| Piece | File |
|---|---|
| Matching (pure) | `lib/payments/bill-tickets.ts` |
| Reading bills for tickets (read only) | `lib/payments/bill-reader.ts` |
| Ticket list and panel get `bill` | `lib/data/conversations.ts` (`withBills`), `lib/data/reply-context.ts` |
| Whose turn | `lib/data/waiting-side.ts`, `components/accountant/logic.ts` (`ticketWaitMinutes`) |
| Labels | `components/tickets/logic.ts` (`billChip`, `ticketClosedLabel`), `components/tickets/reply-timeline.tsx` |
| Close paid, clear SLA on unpaid | `lib/council/job.ts` (`settleBillTickets`), `lib/council/store.ts` (`openBillTickets`) |
| No Teams nudge on unpaid | `lib/teams/notify-store.ts` (`waitingTickets`) |

No new tables, views or columns. Writes only existing `conversations` columns (`status`, `closed_at`,
`sla_breached`, `updated_at`), only in write mode (`JOBS_WRITE_ENABLED=true` and `council` in `JOBS_WRITE_ONLY`).

## Inputs and failure cases

- `renewal_jobs` is written by the Payment Automation service; Shadow only reads it.
- A payment outside the Razorpay link (bank transfer) counts only once the Payment Automation records it.
- A real question asked inside a bill ticket stays on the client until paid. The council usually opens a new ticket
  for a new topic; a senior can close or reopen by hand.
- A bill reminder that lands in a work ticket does not make it a bill ticket (only the opening message counts).
- A failed bill read: the ticket list shows tickets as before (no bill), the job reports `bills: ...` and still marks SLA.
- Closed bill tickets older than 60 days are not looked up (label stays "Closed").
- Known limit: a paid bill ticket reopened by hand, with no new client message, is closed again on the next run.
- A bill that is never paid (waived, superseded) stays "Payment pending" until someone closes the ticket by hand.
- Live check, 8 Dec 2026 (read only): 11 open unpaid bill tickets; Ayurpet, Nyutech and Prem Sah move from Waiting on
  us to Waiting on client. No open bill ticket was paid, so the first write run closes nothing.

## Rollback

Read side: revert the commit. Closing: take `council` out of `JOBS_WRITE_ONLY` (the job then only reports
`details.bills`). Tickets already closed by this step can be reopened by hand.
