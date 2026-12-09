// Payment bill tickets: matching a ticket to its bill, and whose turn it is. Fixtures are made up.
import { describe, expect, it } from 'vitest'
import { ticketWaitMinutes } from '@/components/accountant/logic'
import { billChip, ticketClosedLabel, wantsSuggestedReply } from '@/components/tickets/logic'
import { createFakeSupabase } from '@/lib/data/testing/fake-supabase'
import type { ConversationItem } from '@/lib/data/types'
import { isSlaBreachedNow, isWaitingOnUs, waitingSide } from '@/lib/data/waiting-side'
import { billsForTickets } from './bill-reader'
import { billKeys, billPaidAt, isUnpaidBill, matchBill, type BillRow } from './bill-tickets'

const BILL_TEXT =
  '[File shared: QT-000900.pdf] Hi Team,\nPlease find attached the quotation for December. Kindly arrange the payment.\nPay online: https://rzp.io/rzp/AbC123\nThank you!'

const row = (over: Partial<BillRow> = {}): BillRow => ({
  billing_period: '2026-12-01',
  zoho_estimate_number: 'QT-000900',
  razorpay_short_url: 'https://rzp.io/rzp/AbC123',
  paid_at: null,
  payment_date: null,
  ...over,
})

describe('billKeys and matchBill', () => {
  it('reads the Razorpay link and quote number from the bill message', () => {
    expect(billKeys(BILL_TEXT)).toEqual({ urls: ['https://rzp.io/rzp/AbC123'], quotes: ['QT-000900'] })
    expect(billKeys('Please share the GST working')).toEqual({ urls: [], quotes: [] })
  })

  it('matches by the Razorpay link only, and says whether it is paid', () => {
    expect(matchBill(BILL_TEXT, [row()])).toEqual({ period: '2026-12-01', quote: 'QT-000900', paidAt: null })
    expect(matchBill('Pay online: https://rzp.io/rzp/AbC123', [row({ zoho_estimate_number: 'QT-1' })])?.period).toBe('2026-12-01')
    // A quote number alone (an accountant mentioning it) does not make a bill ticket.
    expect(matchBill('Per QT-000900, please send the GST working', [row()])).toBeNull()
    expect(matchBill(BILL_TEXT, [row({ razorpay_short_url: 'https://rzp.io/rzp/other', zoho_estimate_number: 'QT-1' })])).toBeNull()
  })

  it('takes paid_at, else the payment date at midnight IST', () => {
    expect(billPaidAt({ paid_at: '2026-12-05T06:00:00+00:00', payment_date: '2026-12-04' })).toBe('2026-12-05T06:00:00+00:00')
    expect(billPaidAt({ paid_at: null, payment_date: '2026-12-04' })).toBe('2026-12-04T00:00:00+05:30')
    expect(billPaidAt({ paid_at: null, payment_date: null })).toBeNull()
  })
})

const ticket = (over: Partial<ConversationItem> = {}): ConversationItem => ({
  id: 't1', clientId: 'c1', clientName: 'Client', vaId: 'va1', title: 'December bill', summary: '', status: 'open',
  tag: 'neutral', fault: null, clientTone: null, vaTone: null, slaBreached: false, openedAt: '2026-12-01T05:45:36+00:00',
  openedBy: 'outgoing', closedAt: null, lastMessageAt: '2026-12-05T07:22:55+00:00', lastMessageDirection: 'incoming',
  messageCount: 3, ...over,
})

describe('whose turn on a bill ticket', () => {
  const now = new Date('2026-12-08T10:00:00Z')

  it('client said "Acknowledged" on an unpaid bill: still the client\'s turn, no waiting clock', () => {
    const t = ticket({ bill: { period: '2026-12-01', quote: 'QT-000900', paidAt: null } })
    expect(isUnpaidBill(t)).toBe(true)
    expect(waitingSide(t)).toBe('client')
    expect(isWaitingOnUs(t)).toBe(false)
    expect(isSlaBreachedNow({ ...t, slaBreached: true })).toBe(false)
    expect(ticketWaitMinutes(t, now)).toBeNull()
    expect(billChip(t)).toEqual({ tone: 'pending', label: 'Payment pending, QT-000900' })
    expect(wantsSuggestedReply(t)).toBe(false)
  })

  it('an ordinary ticket where the client spoke last stays on us', () => {
    expect(waitingSide(ticket())).toBe('us')
    expect(isWaitingOnUs(ticket())).toBe(true)
    expect(ticketWaitMinutes(ticket(), now)).toBeGreaterThan(0)
    expect(billChip(ticket())).toBeNull()
  })

  it('a paid bill: no longer held on the client, and the closed label says payment received', () => {
    const paid = ticket({ status: 'closed', closedAt: '2026-12-05T06:00:00Z', bill: { period: '2026-12-01', quote: 'QT-000900', paidAt: '2026-12-05T06:00:00Z' } })
    expect(isUnpaidBill(paid)).toBe(false)
    expect(ticketClosedLabel(paid)).toBe('Closed, payment received')
    expect(billChip(paid)).toEqual({ tone: 'paid', label: 'Paid 5 Dec' })
  })
})

describe('billsForTickets', () => {
  const OPENED = '2026-12-01T05:45:36+00:00'
  const db = () =>
    createFakeSupabase({
      client_messages: [
        { conversation_id: 't1', message_timestamp: OPENED, body: BILL_TEXT },
        // A later reminder in a work ticket must not make it a bill ticket: only the opening message counts.
        { conversation_id: 't2', message_timestamp: '2026-12-02T09:00:00+00:00', body: 'Need the stock sheet' },
        { conversation_id: 't2', message_timestamp: '2026-12-05T06:31:07+00:00', body: 'Pay online: https://rzp.io/rzp/AbC123' },
      ],
      renewal_jobs: [row()],
    }).client as never

  it('finds the bill from the opening message of a ticket our side opened', async () => {
    const out = await billsForTickets(db(), [
      { id: 't1', openedAt: OPENED, openedBy: 'outgoing' },
      { id: 't2', openedAt: '2026-12-02T09:00:00+00:00', openedBy: 'outgoing' },
      { id: 't3', openedAt: OPENED, openedBy: 'incoming' },
    ])
    expect([...out.keys()]).toEqual(['t1'])
    expect(out.get('t1')).toEqual({ period: '2026-12-01', quote: 'QT-000900', paidAt: null })
  })
})
