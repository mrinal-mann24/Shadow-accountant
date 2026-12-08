// Payment bill tickets. Pure, safe anywhere. Spec: specs/payment-bill-tickets.md
// The Payment Automation service posts each monthly bill in the client's WhatsApp group (quote number such as
// QT-000628 and a Razorpay link) and records it in renewal_jobs. When the council opens a ticket from that bill
// message, the ticket is the bill: it is the client's turn until renewal_jobs shows the payment, then it closes.

/** The renewal_jobs fields this needs. */
export type BillRow = {
  billing_period: string
  zoho_estimate_number: string | null
  razorpay_short_url: string | null
  paid_at: string | null
  payment_date: string | null
}

/** The bill a ticket was opened for. paidAt null means unpaid. */
export type TicketBill = { period: string; quote: string | null; paidAt: string | null }

const RAZORPAY = /https?:\/\/rzp\.io\/[A-Za-z0-9/_-]+/g
const QUOTE = /\bQT-\d+\b/g

/** Razorpay links and quote numbers in a message body. */
export function billKeys(body: string | null | undefined): { urls: string[]; quotes: string[] } {
  const text = body ?? ''
  return {
    urls: [...new Set(text.match(RAZORPAY) ?? [])],
    quotes: [...new Set(text.match(QUOTE) ?? [])],
  }
}

/** When the bill was paid: paid_at, else the payment date at midnight IST, else null. */
export function billPaidAt(r: Pick<BillRow, 'paid_at' | 'payment_date'>): string | null {
  if (r.paid_at) return r.paid_at
  if (r.payment_date) return `${r.payment_date.slice(0, 10)}T00:00:00+05:30`
  return null
}

/**
 * The bill whose Razorpay link is in the message, or null. The link is unique per bill and only the Payment Automation
 * posts it; a quote number alone is not enough (an accountant may mention "QT-000628" in a work message).
 */
export function matchBill(body: string | null | undefined, rows: readonly BillRow[]): TicketBill | null {
  const { urls } = billKeys(body)
  if (!urls.length) return null
  const row = rows.find((r) => r.razorpay_short_url && urls.includes(r.razorpay_short_url.trim()))
  if (!row) return null
  return { period: row.billing_period.slice(0, 10), quote: row.zoho_estimate_number, paidAt: billPaidAt(row) }
}

/** True for an open bill ticket whose bill is not paid yet: it is the client's turn, not ours. */
export function isUnpaidBill(t: { bill?: TicketBill | null }): boolean {
  return !!t.bill && !t.bill.paidAt
}
