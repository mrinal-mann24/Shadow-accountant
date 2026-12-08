import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { billKeys, matchBill, type BillRow, type TicketBill } from './bill-tickets'

// Finds which tickets are payment bills (read only). A bill ticket is one our side opened whose opening message is
// the Payment Automation bill: it carries a Razorpay link that renewal_jobs knows.
// Spec: specs/payment-bill-tickets.md

// Small: each query carries ticket ids and their opening times, so the request URL stays well under gateway limits.
const CHUNK = 50
const parts = <T>(xs: T[]): T[][] => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK))

export type BillTicketRef = { id: string; openedAt: string; openedBy: string }

/**
 * Ticket id -> its bill, for tickets opened by our side whose opening message is a bill. The caller has already
 * scoped the tickets. Throws on a read error.
 */
export async function billsForTickets(db: SupabaseClient<Database>, tickets: readonly BillTicketRef[]): Promise<Map<string, TicketBill>> {
  const out = new Map<string, TicketBill>()
  const candidates = tickets.filter((t) => t.openedBy === 'outgoing' && t.openedAt)
  if (!candidates.length) return out

  // The opening message of each candidate: same ticket, same time as opened_at.
  const opening = new Map<string, string>()
  for (const part of parts(candidates)) {
    const { data, error } = await db
      .from('client_messages')
      .select('conversation_id, message_timestamp, body')
      .in('conversation_id', part.map((t) => t.id))
      .in('message_timestamp', [...new Set(part.map((t) => t.openedAt))])
    if (error) throw new Error(`billsForTickets: ${error.message}`)
    const at = new Map(part.map((t) => [t.id, Date.parse(t.openedAt)]))
    for (const m of data ?? []) {
      if (m.conversation_id && Date.parse(m.message_timestamp) === at.get(m.conversation_id)) {
        opening.set(m.conversation_id, `${opening.get(m.conversation_id) ?? ''}\n${m.body ?? ''}`)
      }
    }
  }
  if (!opening.size) return out

  const urls = new Set<string>()
  for (const body of opening.values()) billKeys(body).urls.forEach((u) => urls.add(u))
  const rows: BillRow[] = []
  for (const part of parts([...urls])) {
    const { data, error } = await db
      .from('renewal_jobs')
      .select('billing_period, zoho_estimate_number, razorpay_short_url, paid_at, payment_date')
      .in('razorpay_short_url', part)
    if (error) throw new Error(`billsForTickets: ${error.message}`)
    rows.push(...(data ?? []))
  }
  if (!rows.length) return out

  for (const [id, body] of opening) {
    const bill = matchBill(body, rows)
    if (bill) out.set(id, bill)
  }
  return out
}
