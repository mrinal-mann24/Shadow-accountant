import { describe, expect, it } from 'vitest'
import type { TurnFields } from '@/lib/data/waiting-side'
import { countOverdue, greeting, homeNudge, homeWindowStart, istDateLine, needsYouNow } from './logic'

describe('homeWindowStart', () => {
  it('is 00:00 IST six days before today (IST), even when UTC is still the previous day', () => {
    const start = '2026-11-27T18:30:00.000Z' // 28 Nov 00:00 IST
    expect(homeWindowStart(new Date('2026-12-04T05:30:00Z')).toISOString()).toBe(start) // 4 Dec 11:00 IST
    expect(homeWindowStart(new Date('2026-12-03T20:00:00Z')).toISOString()).toBe(start) // 4 Dec 01:30 IST
    expect(homeWindowStart(new Date('2026-12-04T18:29:00Z')).toISOString()).toBe(start) // 4 Dec 23:59 IST
  })
  it('crosses month and year ends', () => {
    expect(homeWindowStart(new Date('2027-01-03T05:30:00Z')).toISOString()).toBe('2026-12-27T18:30:00.000Z') // 28 Dec
  })
})

describe('needsYouNow', () => {
  it('keeps tickets where the client is waiting on us inside the window', () => {
    const now = new Date('2026-12-04T05:30:00Z')
    const t = (id: string, lastMessageDirection: string | null, lastMessageAt: string, o: Partial<TurnFields> = {}) => ({
      id,
      status: 'open',
      openedBy: 'incoming',
      lastMessageDirection,
      lastMessageAt,
      ...o,
    })
    const out = needsYouNow(
      [
        t('edge', 'incoming', '2026-11-27T18:30:00.000Z'),
        t('old', 'incoming', '2026-11-27T18:29:59.000Z'),
        t('ours', 'outgoing', '2026-12-04T05:00:00.000Z'),
        t('none', null, '2026-12-04T05:00:00.000Z'),
        t('today', 'incoming', '2026-12-04T05:00:00.000Z'),
        t('closed', 'incoming', '2026-12-04T05:00:00.000Z', { status: 'closed' }),
        // The client said "ok" on an unpaid bill: their turn (to pay), not ours.
        t('bill', 'incoming', '2026-12-04T05:00:00.000Z', {
          openedBy: 'outgoing',
          bill: { period: '2026-12-01', quote: 'QT-1', paidAt: null },
        }),
      ],
      now,
    )
    expect(out.map((x) => x.id)).toEqual(['edge', 'today'])
  })
})

describe('istDateLine', () => {
  it('formats the IST date, even when UTC is still the previous day', () => {
    expect(istDateLine(new Date('2026-11-26T09:00:00Z'))).toBe('Thursday, 26 November')
    expect(istDateLine(new Date('2026-11-25T20:00:00Z'))).toBe('Thursday, 26 November')
  })
})

describe('greeting', () => {
  it('follows the IST hour', () => {
    expect(greeting(new Date('2026-11-26T03:00:00Z'))).toBe('Good morning') // 8:30 am
    expect(greeting(new Date('2026-11-26T06:30:00Z'))).toBe('Good afternoon') // 12:00 pm
    expect(greeting(new Date('2026-11-26T11:29:00Z'))).toBe('Good afternoon') // 4:59 pm
    expect(greeting(new Date('2026-11-26T11:30:00Z'))).toBe('Good evening') // 5:00 pm
  })
})

describe('homeNudge', () => {
  const base = { waitingClients: 0, firstWaitingClient: null, slaBreached: 0, followUpsDue: 0, openTickets: 0 }
  it('leads with waiting clients and names the first one', () => {
    expect(homeNudge({ ...base, waitingClients: 3, firstWaitingClient: 'Nyvu', slaBreached: 2 })).toBe(
      '3 clients are waiting on your team. Start with Nyvu.',
    )
    expect(homeNudge({ ...base, waitingClients: 1 })).toBe('1 client is waiting on your team.')
  })
  it('falls back to SLA, follow-ups, open tickets, then nothing', () => {
    expect(homeNudge({ ...base, slaBreached: 1, followUpsDue: 4 })).toBe('1 open ticket is past SLA.')
    expect(homeNudge({ ...base, followUpsDue: 2, openTickets: 5 })).toBe('2 follow-ups are due.')
    expect(homeNudge({ ...base, followUpsDue: null, openTickets: 1 })).toBe('No client is waiting. 1 open ticket to work through.')
    expect(homeNudge(base)).toBe('Nothing is waiting on you right now.')
  })
})

describe('countOverdue', () => {
  it('counts missed items and past due times only', () => {
    const now = new Date('2026-11-26T10:00:00Z')
    expect(
      countOverdue(
        [
          { status: 'missed', dueAt: null },
          { status: 'open', dueAt: '2026-11-26T09:00:00Z' },
          { status: 'open', dueAt: '2026-11-26T12:00:00Z' },
          { status: 'open', dueAt: null },
          { status: 'open', dueAt: 'bad' },
        ],
        now,
      ),
    ).toBe(2)
  })
})
