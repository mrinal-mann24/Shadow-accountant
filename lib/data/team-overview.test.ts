import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => null }))

import { computeHomeKpis, sortTicketsBySlaLag } from '@/components/accountant/logic'
import { teamKpis } from '@/components/admin/kpis'
import { needsYouNow } from '@/components/home/logic'
import { ticketUrgency } from '@/components/tickets/logic'
import { TEST_CLIENT_IDS } from '@/lib/test-clients'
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

describe('Unanswered: clients waiting for a reply, live from the tickets', () => {
  const now = new Date('2026-11-26T08:00:00Z')
  const vas = [
    { va_id: 'va1', va_name: 'Asha', status: 'active' },
    { va_id: 'va2', va_name: 'Ravi', status: 'active' },
  ]
  const testId = [...TEST_CLIENT_IDS][0]
  const clients = [client('c1', 'va1'), client('c2', 'va1'), client('c3', 'va2'), client('c4', null as unknown as string), client(testId, 'va1')]
  const unpaid = { period: '2026-11-01', quote: 'QT-1', paidAt: null }
  const tickets = [
    // Two tickets of one client waiting on us: one client.
    ticket('c1-a', { clientId: 'c1' }),
    ticket('c1-b', { clientId: 'c1' }),
    // Our reply last: not waiting.
    ticket('c2-replied', { clientId: 'c2', lastMessageDirection: 'outgoing' }),
    // Unpaid bill, even after the client's "ok": the client's turn.
    ticket('c3-bill', { clientId: 'c3', openedBy: 'outgoing', lastMessageDirection: 'incoming', bill: unpaid }),
    // Unassigned client waiting: in the team total, on no accountant's card.
    ticket('c4-waiting', { clientId: 'c4' }),
    // Test client waiting: left out everywhere.
    ticket('test-waiting', { clientId: testId }),
  ]

  it('counts distinct clients per accountant and in the team total, leaving out test clients', () => {
    const o = buildTeamOverview(vas, clients, tickets)
    const asha = o.accountants.find((a) => a.vaId === 'va1')!
    const ravi = o.accountants.find((a) => a.vaId === 'va2')!
    expect(asha.unansweredClients).toBe(1)
    expect(ravi.unansweredClients).toBe(0)
    expect(o.unansweredClients).toBe(2)
    // The test client is not a client, a waiting ticket or a client waiting.
    expect(asha.clientCount).toBe(2)
    expect(asha.openTickets).toBe(2)
    expect(o.unassignedClients).toBe(1)
  })

  it('Home KPI, Admin KPI and the Team cards agree on the same tickets', () => {
    // Home: test clients filtered at the page, then its "waiting on us" set.
    const homeTickets = needsYouNow(tickets.filter((t) => t.clientId !== testId), now)
    const home = computeHomeKpis([], homeTickets).unanswered
    const o = buildTeamOverview(vas, clients, tickets)
    const admin = teamKpis(o, clients.filter((c) => c.id !== testId)).unansweredClients
    expect(home).toBe(2)
    expect(admin).toBe(2)
    // Assigned clients' cards plus the one unassigned waiting client.
    expect(o.accountants.reduce((s, a) => s + a.unansweredClients, 0) + 1).toBe(admin)
  })

  it('leaves test clients out of escalations and lowest health', () => {
    const scored = { ...client(testId, 'va1'), serviceScore: 10 } as ClientListItem
    const o = buildTeamOverview(vas, [scored], [ticket('esc', { clientId: testId, tag: 'escalation' })])
    expect(o.escalations).toEqual([])
    expect(o.lowestHealth).toEqual([])
    expect(o.accountants[0].clientCount).toBe(0)
  })
})
