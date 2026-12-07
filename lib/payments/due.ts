// Payment due for an Ops client. Pure, safe anywhere. Two read-only sources, both kept by the Payment Automation
// service (its context/ARCHITECTURE.md, section 3.8):
// - renewal_jobs (Supabase): one row per billed cycle; unpaid while it has neither paid_at nor payment_date.
// - HubSpot deal "Next Renewal Date" (next_renewal_date): the start of the next unpaid period. It moves forward only
//   when a payment is recorded, so a date on or before today means the client owes since then, and a later date
//   means they have paid up to the day before. Blank or 1970-01-01 is HubSpot's "not set".
// An unpaid renewal cycle wins (it is the bill that actually went out); otherwise the HubSpot date decides.
import { istDate } from '@/lib/followups/dates'

export type RenewalRow = { billing_period: string; paid_at: string | null; payment_date: string | null }

export type PaymentDue =
  | { state: 'due'; since: string; days: number; quoted: boolean }
  | { state: 'paid'; on: string | null; until: string | null }
  | { state: 'no_date' }

const ymd = (v: string): string => v.slice(0, 10)
const DATE = /^\d{4}-\d{2}-\d{2}$/

function daysBetween(fromYmd: string, toYmd: string): number {
  return Math.max(0, Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86_400_000))
}

function dayBefore(d: string): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
}

/** HubSpot's Next Renewal Date as YYYY-MM-DD, or null when blank, unreadable or the 1970 placeholder. */
export function renewalDate(raw: string | null | undefined): string | null {
  const v = String(raw ?? '').trim().slice(0, 10)
  return DATE.test(v) && v > '1971-01-01' ? v : null
}

/**
 * rows: this deal's renewal_jobs rows. nextRenewal: the deal's Next Renewal Date (raw), or undefined when HubSpot was
 * not read. hasDeal: the client has a HubSpot deal. Null means there is nothing to show.
 */
export function paymentDueOf(
  rows: readonly RenewalRow[],
  todayYmd: string,
  nextRenewal?: string | null,
  hasDeal = false,
): PaymentDue | null {
  const started = rows.filter((r) => r.billing_period && ymd(r.billing_period) <= todayYmd)
  const unpaid = started
    .filter((r) => !r.paid_at && !r.payment_date)
    .map((r) => ymd(r.billing_period))
    .sort()
  if (unpaid.length) return { state: 'due', since: unpaid[0], days: daysBetween(unpaid[0], todayYmd), quoted: true }

  const newest = [...started].sort((a, b) => ymd(b.billing_period).localeCompare(ymd(a.billing_period)))[0]
  const paidOn = newest ? (newest.payment_date ? ymd(newest.payment_date) : istDate(newest.paid_at as string)) : null

  const next = renewalDate(nextRenewal)
  if (next && next <= todayYmd) {
    // A paid renewal row for this very period means HubSpot has not caught up yet: trust the payment.
    const paidThis = started.some((r) => ymd(r.billing_period) === next && (r.paid_at || r.payment_date))
    if (!paidThis) {
      const quoted = started.some((r) => ymd(r.billing_period) === next)
      return { state: 'due', since: next, days: daysBetween(next, todayYmd), quoted }
    }
  }
  if (next && next > todayYmd) return { state: 'paid', on: paidOn, until: dayBefore(next) }
  if (paidOn) return { state: 'paid', on: paidOn, until: null }
  return hasDeal ? { state: 'no_date' } : null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "5 Dec", or "31 Aug 2027" when the year is not the reference year. */
function short(d: string, refYear: string): string {
  const base = `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1] ?? ''}`
  return d.slice(0, 4) === refYear ? base : `${base} ${d.slice(0, 4)}`
}

export type PaymentLabel = { text: string; detail: string; title: string; tone: 'due' | 'paid' | 'none' }

const SOURCE = 'From the renewal flow and the HubSpot Next Renewal Date'

/** "Due 6 days" / "since 1 Dec", "Paid till 31 Dec" / "paid 5 Dec", "Paid 5 Dec", or "No due date". */
export function paymentLabel(p: PaymentDue, todayYmd: string): PaymentLabel {
  const year = todayYmd.slice(0, 4)
  if (p.state === 'no_date') {
    return { text: 'No due date', detail: 'set it in HubSpot', title: 'The HubSpot deal has no Next Renewal Date', tone: 'none' }
  }
  if (p.state === 'paid') {
    const paid = p.on ? `paid ${short(p.on, year)}` : ''
    if (p.until) return { text: `Paid till ${short(p.until, year)}`, detail: paid, title: SOURCE, tone: 'paid' }
    return { text: `Paid ${short(p.on as string, year)}`, detail: '', title: SOURCE, tone: 'paid' }
  }
  const text = p.days === 0 ? 'Due today' : `Due ${p.days} ${p.days === 1 ? 'day' : 'days'}`
  const since = `since ${short(p.since, year)}`
  return {
    text,
    detail: p.quoted ? since : `${since}, no bill sent`,
    title: p.quoted ? `Unpaid since ${short(p.since, year)}` : `HubSpot says due since ${short(p.since, year)}; no bill went out for it`,
    tone: 'due',
  }
}
