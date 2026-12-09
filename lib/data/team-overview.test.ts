import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => null }))

import { computeHomeKpis, sortTicketsBySlaLag } from '@/components/accountant/logic'
import { teamKpis } from '@/components/admin/kpis'
import { needsYouNow } from '@/components/home/logic'
import { ticketUrgency } from '@/components/tickets/logic'
import { buildTeamOverview } from './admin'
import type { ClientListItem, ConversationItem } from './types'

const client = (id: string, vaId: string) => ({ id, name: id, vaId, serviceScore: null, unansweredCount: 0 }) as unknown as ClientListItem

function ticket(id: string, o: Partial<ConversationItem>): ConversationItem {
  return {
    id,
    clientId: 'c1',
    clientName: 'Alpha',
    vaId: 'va1',
    title: id,
    summary: '',
    status: 'open',
    tag: 'neutral',
    fault: null,
    clientTone: null,
    vaTone: null,
    slaBreached: false,
    openedAt: '2026-11-26T06:00:00Z',
    openedBy: 'incoming',
    closedAt: null,
    lastMessageAt: '2026-11-26T07:00:00Z',
    lastMessageDirection: 'incoming',
    messageCount: 2,
    ...o,
  }
}

describe('buildTeamOverview open tickets', () => {
  it('counts only tickets waiting on us (isWaitingOnUs): we replied last, we asked, or an unpaid bill are left out', () => {
    const tickets = [
      ticket('client-asked', { openedBy: 'incoming', lastMessageDirection: 'incoming' }),
      ticket('we-replied', { openedBy: 'incoming', lastMessageDirection: 'outgoing' }),
      ticket('we-asked', { openedBy: 'outgoing', lastMessageDirection: 'outgoing' }),
      ticket('client-answered', { openedBy: 'outgoing', lastMessageDirection: 'incoming' }),
      ticket('unpaid-bill', { openedBy: 'outgoing', lastMessageDirection: 'incoming', bill: { period: '2026-11-01', quote: 'QT-1', paidAt: null } }),
    ]
    const o = buildTeamOverview([{ va_id: 'va1', va_name: 'Asha', status: 'active' }], [client('c1', 'va1')], tickets)
    expect(o.accountants[0].openTickets).toBe(2)
    // The same tickets Home lists as waiting on us (without its 7 day window).
    expect(o.accountants[0].openTickets).toBe(needsYouNow(tickets, new Date('2026-11-26T08:00:00Z')).length)
  })
})

describe('SLA breached now: every screen counts the same tickets', () => {
  const now = new Date('2026-11-26T08:00:00Z')
  const unpaid = { period: '2026-11-01', quote: 'QT-1', paidAt: null }
  const tickets = [
    ticket('breached-waiting', { slaBreached: true, lastMessageDirection: 'incoming' }),
    // Stored flag set, but our team has replied since: history, not a breach now.
    ticket('breached-replied', { slaBreached: true, lastMessageDirection: 'outgoing' }),
    // The council clears the flag on unpaid bills; even if it were set, the client's "ok" does not make it ours.
    ticket('bill', { slaBreached: true, openedBy: 'outgoing', lastMessageDirection: 'incoming', bill: unpaid }),
    ticket('waiting', { lastMessageDirection: 'incoming' }),
  ]

  it('Home KPI, Home list, row colour and the Team numbers agree', () => {
    const home = needsYouNow(tickets, now)
    expect(home.map((t) => t.id)).toEqual(['breached-waiting', 'waiting'])
    const kpi = computeHomeKpis([], home).slaBreached
    const red = sortTicketsBySlaLag(home, now).filter((t) => ticketUrgency(t, now) === 'breached')
    const overview = buildTeamOverview([{ va_id: 'va1', va_name: 'Asha', status: 'active' }], [client('c1', 'va1')], tickets)
    expect(red.map((t) => t.id)).toEqual(['breached-waiting'])
    expect(kpi).toBe(1)
    expect(overview.accountants[0].slaBreachedOpen).toBe(1)
    expect(teamKpis(overview, [client('c1', 'va1')]).slaBreached).toBe(1)
  })
})
