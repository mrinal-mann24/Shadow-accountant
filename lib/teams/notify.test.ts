import { describe, expect, it, vi } from 'vitest'

// Cards are stubbed so these tests check routing, dedup and timing only (cards.ts has its own tests).
// The stubs keep team, so the tests can check which cards go out with the team's buttons.
vi.mock('./cards', () => ({
  ticketCard: (t: { id: string }, o: { team?: boolean; urgent?: boolean }) => ({
    type: 'AdaptiveCard',
    version: '1.5',
    body: [],
    kind: 'ticket',
    id: t.id,
    team: o.team,
    urgent: o.urgent,
  }),
  reminderCard: (t: { id: string }, o: { waitingMinutes: number; ref: string }) => ({
    type: 'AdaptiveCard',
    version: '1.5',
    body: [],
    kind: 'reminder',
    id: t.id,
    ...o,
  }),
  escalationCard: (t: { id: string }, o: { waitingMinutes: number; ref: string; accountants: unknown[]; urgent?: boolean }) => ({
    type: 'AdaptiveCard',
    version: '1.5',
    body: [],
    kind: 'escalation',
    id: t.id,
    ...o,
  }),
  cardAttachment: (card: unknown) => ({
    type: 'message',
    attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: card }],
  }),
}))
vi.mock('./connector', () => ({ defaultConnector: () => null }))
vi.mock('./store', () => ({
  supabaseTeamsStore: () => {
    throw new Error('real store must not be used in tests')
  },
}))

import {
  closedCardHandled,
  CLOSED_HOURS_NOTE,
  ESCALATE_AFTER_MINUTES,
  MAX_SENDS_PER_RUN,
  MAX_UPDATES_PER_RUN,
  NO_CHANNELS_ERROR,
  NO_CONNECTOR_ERROR,
  REMIND_AFTER_MINUTES,
  runTeamsNotifyJob,
  type NotifyDeps,
} from './notify'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { createFakeSupabase } from '@/lib/data/testing/fake-supabase'
import {
  isSerious,
  MAX_ROWS,
  onlyInforms,
  rowLimitWarning,
  supabaseNotifyReads,
  type ClosedTicketCard,
  type NotifyReads,
  type PilotClient,
} from './notify-store'
import type { AppUser } from '@/lib/auth/types'
import { FIRST_TOUCH_OFFICE } from '@/lib/touches/templates'
import type {
  NotificationKind,
  NotificationRow,
  OutgoingActivity,
  PersonalChats,
  TeamsChannelMap,
  TeamsConnector,
  TeamsStore,
  TicketForCard,
} from './types'

// Monday 16 Nov 2026, 12:00 IST.
const NOW = new Date('2026-11-16T06:30:00.000Z')
const TZ = 'Asia/Kolkata'
const ist = (local: string) => new Date(`${local}+05:30`).toISOString()

const CLIENTS: PilotClient[] = [
  { clientId: 'c1', clientName: 'Acme', vaId: 'va1' },
  { clientId: 'c2', clientName: 'Beta', vaId: 'va2' },
]

const MAP: TeamsChannelMap = {
  serviceUrl: 'https://smba.trafficmanager.net/in/',
  tenantId: 't',
  teamId: 'team',
  accountants: { va1: { id: 'ch-va1', name: 'Asha' }, va2: { id: 'ch-va2', name: 'Bala' } },
  escalations: { id: 'ch-esc', name: 'Escalations' },
}

function ticket(p: Partial<TicketForCard> & { id: string }): TicketForCard {
  return {
    clientId: 'c1',
    clientName: 'Acme',
    title: 'GST query',
    summary: 'Client asked about GST',
    tag: null,
    status: 'open',
    openedAt: ist('2026-11-16T11:30:00'),
    lastMessageAt: ist('2026-11-16T11:30:00'),
    lastMessageDirection: 'incoming',
    vaId: 'va1',
    vaName: 'Asha',
    slaBreached: false,
    ...p,
  }
}

/** A message our team sent in a client's group. processed: the council has read it (conversationId is its ticket, or null). */
type TeamMessage = { clientId: string; at: string; conversationId: string | null; processed: boolean }

/** Reads that apply the same filters the SQL does, from in-memory rows. */
function fakeReads(o: {
  tickets?: TicketForCard[]
  created?: Record<string, string>
  team?: TeamMessage[]
  closed?: ClosedTicketCard[]
  /** Tickets where the client only sent a file or an update. */
  informs?: string[]
  /** Call requests nobody has answered: ticket id to the time of the request. */
  calls?: Record<string, string>
  /** Tickets only callRequests returns (an unpaid bill is not "waiting on us"). */
  bills?: TicketForCard[]
}): NotifyReads {
  const tickets = o.tickets ?? []
  const createdAt = (t: TicketForCard) => o.created?.[t.id] ?? t.openedAt
  return {
    pilotClients: async () => CLIENTS,
    newTickets: async (clients, f) =>
      tickets.filter(
        (t) =>
          t.status === 'open' &&
          clients.some((c) => c.clientId === t.clientId) &&
          createdAt(t) >= f.createdSince &&
          t.openedAt >= f.openedSince,
      ),
    waitingTickets: async (clients, f) =>
      tickets.filter(
        (t) =>
          t.status === 'open' &&
          t.lastMessageDirection === 'incoming' &&
          clients.some((c) => c.clientId === t.clientId) &&
          t.lastMessageAt >= f.lastMessageSince,
      ),
    seriousTickets: async (clients) =>
      tickets.filter((t) => t.status === 'open' && t.lastMessageDirection === 'incoming' && isSerious(t) && clients.some((c) => c.clientId === t.clientId)),
    noReplyNeeded: async (list) => new Set(list.map((t) => t.id).filter((id) => o.informs?.includes(id))),
    callRequests: async (_clients, f) =>
      [...tickets, ...(o.bills ?? [])].flatMap((ticket) => {
        const at = o.calls?.[ticket.id]
        return at && ticket.status === 'open' && ticket.lastMessageAt >= f.lastMessageSince ? [{ ticket, at }] : []
      }),
    teamWroteSince: async (list) =>
      new Set(list.filter((t) => (o.team ?? []).some((m) => m.clientId === t.clientId && m.at > t.lastMessageAt)).map((t) => t.id)),
    // Same rule as the SQL: a team message after the ticket's last client message, on this ticket or not read yet.
    repliedTickets: async (list) =>
      new Set(
        list
          .filter((t) =>
            (o.team ?? []).some(
              (m) => m.clientId === t.clientId && m.at > t.lastMessageAt && (!m.processed || m.conversationId === t.id),
            ),
          )
          .map((t) => t.id),
      ),
    closedTicketCards: async (clients, f) =>
      (o.closed ?? []).filter((c) => c.closedAt >= f.closedSince && clients.some((x) => x.clientId === c.ticket.clientId)),
  }
}

type FakeStore = TeamsStore & { rows: Map<string, NotificationRow>; released: string[]; claimResult?: boolean }

function fakeStore(
  o: { map?: TeamsChannelMap | null; rows?: NotificationRow[]; claimResult?: boolean; chats?: PersonalChats } = {},
): FakeStore {
  const key = (k: NotificationKind, ref: string) => `${k}:${ref}`
  const rows = new Map<string, NotificationRow>((o.rows ?? []).map((r) => [key(r.kind, r.ref_id), r]))
  const store: FakeStore = {
    rows,
    released: [],
    claimResult: o.claimResult,
    channels: async () => (o.map === undefined ? MAP : o.map),
    saveChannels: async () => {},
    personalChats: async () => structuredClone(o.chats ?? {}),
    savePersonalChat: async () => {},
    sentRefs: async (kind, refs) => new Set(refs.filter((r) => rows.has(key(kind, r)))),
    claim: vi.fn(async (r) => {
      if (store.claimResult === false) return false
      if (rows.has(key(r.kind, r.ref_id))) return false
      rows.set(key(r.kind, r.ref_id), {
        ...r,
        activity_id: null,
        sent_at: NOW.toISOString(),
        action: null,
        action_by: null,
        action_at: null,
      })
      return true
    }),
    release: vi.fn(async (kind, ref) => {
      rows.delete(key(kind, ref))
      store.released.push(key(kind, ref))
    }),
    setActivityId: vi.fn(async (kind, ref, id, channelId) => {
      const r = rows.get(key(kind, ref))
      if (r) r.activity_id = id
      if (r && channelId) r.channel_id = channelId
    }),
    get: async (kind, ref) => rows.get(key(kind, ref)) ?? null,
    recordAction: async () => {},
    ticketForCard: async () => null,
    accountants: async () => [
      { vaId: 'va1', name: 'Asha', email: 'asha@x.in', teamsUserId: null },
      { vaId: 'va2', name: 'Bala', email: 'bala@x.in', teamsUserId: null },
    ],
  }
  return store
}

type Sent = { conversationId: string; card: Record<string, unknown> }

function fakeConnector(fail: (card: Record<string, unknown>) => boolean = () => false): TeamsConnector & { sent: Sent[] } {
  const sent: Sent[] = []
  let n = 0
  return {
    sent,
    send: vi.fn(async (_url: string, conversationId: string, activity: OutgoingActivity) => {
      const card = activity.attachments![0].content as unknown as Record<string, unknown>
      if (fail(card)) throw new Error('Teams said 502')
      sent.push({ conversationId, card })
      return { id: `act-${++n}` }
    }),
    update: async () => {},
    member: async () => ({ email: null, name: null, aadObjectId: null }),
  }
}

function deps(p: Partial<NotifyDeps>): NotifyDeps {
  return { siteUrl: 'https://shadow.test', timezone: TZ, ...p }
}

const run = (d: NotifyDeps, o: { write?: boolean; now?: Date } = {}) =>
  runTeamsNotifyJob({ write: o.write ?? true, now: o.now ?? NOW }, d)

describe('runTeamsNotifyJob closed-ticket cards', () => {
  const closedCard = (p: Partial<ClosedTicketCard> & { refId: string }): ClosedTicketCard => ({
    kind: 'ticket',
    channelId: 'chat-admin',
    activityId: `act-${p.refId}`,
    ticket: ticket({ id: p.refId.split('@')[0], status: 'closed' }),
    closedAt: ist('2026-11-16T11:00:00'),
    closedBy: 'ai',
    ...p,
  })
  const closedOf = (r: { details?: unknown }) => (r.details as { closedCards?: { status: string }[] } | undefined)?.closedCards
  const chats: PersonalChats = {
    'admin@x.in': { conversationId: 'chat-admin', serviceUrl: 'https://smba.trafficmanager.net/in/', name: 'Admin', at: NOW.toISOString() },
  }

  it('says who closed it: Shadow automatically, or the team in Shadow', () => {
    expect(closedCardHandled('ai', 'x')).toMatchObject({ action: 'closed', by: 'Shadow (automatically)' })
    expect(closedCardHandled('person', 'x')).toMatchObject({ action: 'closed', by: 'the team in Shadow' })
  })

  it('a dry run lists the cards it would update and changes nothing', async () => {
    const store = fakeStore({ chats })
    const recordAction = vi.fn(async () => {})
    store.recordAction = recordAction
    const connector = fakeConnector()
    const update = vi.fn(async () => {})
    connector.update = update
    const r = await run(deps({ store, connector, reads: fakeReads({ closed: [closedCard({ refId: 't1' })] }) }), { write: false })
    expect(closedOf(r)).toEqual([{ kind: 'ticket', ref: 't1', client: 'Acme', closedBy: 'ai', status: 'would_update' }])
    expect(update).not.toHaveBeenCalled()
    expect(recordAction).not.toHaveBeenCalled()
  })

  it('the card of a daily repeat is updated with the waiting time of its message', async () => {
    const connector = fakeConnector()
    const update = vi.fn(async () => {})
    connector.update = update
    const ref = `t2@${ist('2026-11-12T10:00:00')}#2026-11-14`
    const r = await run(deps({ store: fakeStore({ chats }), connector, reads: fakeReads({ closed: [closedCard({ refId: ref, kind: 'escalation' })] }) }))
    expect(r.errors).toEqual([])
    expect(update).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(update.mock.calls)).not.toMatch(/NaN|"waitingMinutes":null/)
  })

  it('a write run updates each live card in place and records the close, even when nothing new is found', async () => {
    const store = fakeStore({ chats })
    const recordAction = vi.fn(async () => {})
    store.recordAction = recordAction
    const connector = fakeConnector()
    const update = vi.fn(async () => {})
    connector.update = update
    const ref = `t2@${ist('2026-11-16T10:00:00')}`
    const r = await run(
      deps({
        store,
        connector,
        reads: fakeReads({ closed: [closedCard({ refId: 't1' }), closedCard({ refId: ref, kind: 'escalation', closedBy: 'person' })] }),
      }),
    )
    expect(update).toHaveBeenCalledTimes(2)
    expect(update).toHaveBeenCalledWith('https://smba.trafficmanager.net/in/', 'chat-admin', 'act-t1', expect.anything())
    expect(update).toHaveBeenCalledWith('https://smba.trafficmanager.net/in/', 'chat-admin', `act-${ref}`, expect.anything())
    expect(recordAction).toHaveBeenCalledWith('ticket', 't1', 'closed', 'shadow-ai', NOW.toISOString())
    expect(recordAction).toHaveBeenCalledWith('escalation', ref, 'closed', 'shadow', NOW.toISOString())
    expect(r.written).toBe(2)
    expect(connector.sent).toEqual([])
  })

  it('a failed update is reported and not recorded, so the next run tries again', async () => {
    const store = fakeStore({ chats })
    const recordAction = vi.fn(async () => {})
    store.recordAction = recordAction
    const connector = fakeConnector()
    connector.update = vi.fn(async () => {
      throw new Error('Teams said 404')
    })
    const r = await run(deps({ store, connector, reads: fakeReads({ closed: [closedCard({ refId: 't1' })] }) }))
    expect(closedOf(r)).toEqual([expect.objectContaining({ ref: 't1', status: 'failed' })])
    expect(r.errors.join(' ')).toContain('closed card ticket t1 (Acme): Teams said 404')
    expect(recordAction).not.toHaveBeenCalled()
  })

  it(`updates at most ${MAX_UPDATES_PER_RUN} per run; the rest are deferred`, async () => {
    const store = fakeStore({ chats })
    const connector = fakeConnector()
    const many = Array.from({ length: MAX_UPDATES_PER_RUN + 2 }, (_, i) => closedCard({ refId: `t${i}` }))
    const r = await run(deps({ store, connector, reads: fakeReads({ closed: many }) }), { write: false })
    const statuses = (closedOf(r) ?? []).map((c) => c.status)
    expect(statuses.filter((s) => s === 'deferred')).toHaveLength(2)
  })
})

describe('runTeamsNotifyJob new tickets', () => {
  it('never sends a history ticket (opened 3 days ago, created by the backfill just now)', async () => {
    const t = ticket({
      id: 'old',
      openedAt: ist('2026-11-13T11:00:00'),
      lastMessageAt: ist('2026-11-13T11:00:00'),
      lastMessageDirection: 'outgoing',
    })
    const connector = fakeConnector()
    const res = await run(deps({ reads: fakeReads({ tickets: [t], created: { old: NOW.toISOString() } }), store: fakeStore(), connector }))
    expect(connector.sent).toEqual([])
    expect(res.written).toBe(0)
  })

  it('sends a new ticket once to the accountant channel, and not again on the next run', async () => {
    const t = ticket({ id: 't1', lastMessageDirection: 'outgoing' })
    const store = fakeStore()
    const connector = fakeConnector()
    const d = deps({ reads: fakeReads({ tickets: [t] }), store, connector })
    const first = await run(d)
    expect(first.written).toBe(1)
    expect(first.errors).toEqual([])
    expect(connector.sent).toEqual([{ conversationId: 'ch-va1', card: expect.objectContaining({ kind: 'ticket', id: 't1' }) }])
    expect(store.rows.get('ticket:t1')).toMatchObject({ client_id: 'c1', channel_id: 'ch-va1', activity_id: 'act-1' })
    const second = await run(d)
    expect(second.written).toBe(0)
    expect(connector.sent).toHaveLength(1)
  })

  it('does not send when the claim is lost to another run', async () => {
    const store = fakeStore({ claimResult: false })
    const connector = fakeConnector()
    const res = await run(deps({ reads: fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] }), store, connector }))
    expect(connector.send).not.toHaveBeenCalled()
    expect(res.written).toBe(0)
    expect(res.details).toMatchObject({ cards: [expect.objectContaining({ ref: 't1', status: 'already_sent' })] })
  })

  it('a failed send releases its claim, records the error and the run goes on', async () => {
    const tickets = [
      ticket({ id: 'bad', lastMessageDirection: 'outgoing' }),
      ticket({ id: 'good', clientId: 'c2', clientName: 'Beta', vaId: 'va2', lastMessageDirection: 'outgoing' }),
    ]
    const store = fakeStore()
    const connector = fakeConnector((card) => card.id === 'bad')
    const res = await run(deps({ reads: fakeReads({ tickets }), store, connector }))
    expect(store.release).toHaveBeenCalledWith('ticket', 'bad')
    expect(store.rows.has('ticket:bad')).toBe(false)
    expect(res.errors).toEqual([expect.stringMatching(/ticket bad \(Acme\): Teams said 502/)])
    expect(res.written).toBe(1)
    expect(connector.sent.map((s) => s.conversationId)).toEqual(['ch-va2'])
  })

  it('an accountant with no channel goes to Escalations with an error line', async () => {
    const map: TeamsChannelMap = { ...MAP, accountants: { va2: MAP.accountants.va2 } }
    const connector = fakeConnector()
    const res = await run(
      deps({ reads: fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] }), store: fakeStore({ map }), connector }),
    )
    expect(connector.sent.map((s) => s.conversationId)).toEqual(['ch-esc'])
    expect(connector.sent[0].card.team).toBe(false) // the Admins get the buttons
    expect(res.written).toBe(1)
    expect(res.errors).toEqual([expect.stringMatching(/Accountant Asha \(va1\) has not opened Shadow in Teams: 1 card/)])
  })

  it('skips with an error when the accountant is not reachable and nobody gets escalations', async () => {
    const map: TeamsChannelMap = { ...MAP, accountants: { va2: MAP.accountants.va2 }, escalations: null }
    const connector = fakeConnector()
    const res = await run(
      deps({ reads: fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] }), store: fakeStore({ map }), connector }),
    )
    expect(connector.sent).toEqual([])
    expect(res.errors.join('\n')).toMatch(/Nowhere to send in Teams .*ticket t1 \(Acme\)/)
  })

  it('sends nothing, with a note and no error, when nobody has opened Shadow and nothing is linked', async () => {
    const map: TeamsChannelMap = { ...MAP, accountants: {}, escalations: null }
    const connector = fakeConnector()
    const res = await run(
      deps({ reads: fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] }), store: fakeStore({ map }), connector }),
    )
    expect(connector.sent).toEqual([])
    expect(res.errors).toEqual([])
    expect((res.details as { note: string }).note).toBe(NO_CHANNELS_ERROR)
  })
})

describe('runTeamsNotifyJob 1:1 chats', () => {
  const SVC = 'https://smba.trafficmanager.net/in/'
  const chat = (id: string) => ({ conversationId: id, serviceUrl: SVC, name: null, at: '' })
  const people: Record<string, AppUser> = {
    'asha@x.in': { id: 'u1', email: 'asha@x.in', name: 'Asha', role: 'senior_accountant', vaId: 'va1' },
    'raghav@x.in': { id: 'u2', email: 'raghav@x.in', name: 'Raghav', role: 'admin', vaId: null },
    'priya@x.in': { id: 'u3', email: 'priya@x.in', name: 'Priya', role: 'admin', vaId: null },
    'eng@x.in': { id: 'u4', email: 'eng@x.in', name: 'Eng', role: 'engineer', vaId: null },
  }
  const chats: PersonalChats = {
    'asha@x.in': chat('a:asha'),
    'raghav@x.in': chat('a:raghav'),
    'priya@x.in': chat('a:priya'),
    'eng@x.in': chat('a:eng'),
    'gone@x.in': chat('a:gone'), // no access any more
  }
  const resolveUser = async (email: string) => people[email] ?? null
  const waiting = ticket({ id: 'w1', openedAt: ist('2026-11-14T10:00:00'), lastMessageAt: ist('2026-11-16T10:00:00') })
  const created = { w1: ist('2026-11-14T10:00:00') }
  /** No accountant on the ticket, so its cards fall back to the Admins and Engineers. */
  const orphan = { ...waiting, vaId: null, vaName: null }

  it("with no intern, tickets and escalations go to the senior accountant's 1:1 chat, never to the Admins or someone without access", async () => {
    const store = fakeStore({ chats })
    const connector = fakeConnector()
    const res = await run(
      deps({
        reads: fakeReads({ tickets: [ticket({ id: 'new1', lastMessageDirection: 'outgoing' }), waiting], created }),
        store,
        connector,
        resolveUser,
      }),
    )
    const to = (kind: string) => connector.sent.filter((s) => s.card.kind === kind).map((s) => s.conversationId)
    expect(to('ticket')).toEqual(['a:asha'])
    expect(to('reminder')).toEqual([]) // the escalation is enough: same person
    expect(to('escalation')).toEqual(['a:asha'])
    expect(connector.sent.map((s) => s.conversationId)).not.toContain('a:gone')
    expect(connector.sent.map((s) => s.conversationId)).not.toContain('ch-esc')
    expect(store.rows.get(`escalation:w1@${ist('2026-11-16T10:00:00')}`)).toMatchObject({ channel_id: 'a:asha' })
    expect(res.errors).toEqual([])
    expect((res.details as { warnings?: string[] }).warnings).toEqual([expect.stringMatching(/gone@x\.in: no access/)])
  })

  it('an accountant who has not opened Shadow falls back to their linked channel; with no channel at all, to the escalation chats', async () => {
    const connector = fakeConnector()
    const t = ticket({ id: 'b1', clientId: 'c2', clientName: 'Beta', vaId: 'va2', vaName: 'Bala', lastMessageDirection: 'outgoing' })
    await run(deps({ reads: fakeReads({ tickets: [t] }), store: fakeStore({ chats }), connector, resolveUser }))
    expect(connector.sent.map((s) => s.conversationId)).toEqual(['ch-va2'])

    const none = fakeConnector()
    const res = await run(deps({ reads: fakeReads({ tickets: [t] }), store: fakeStore({ chats, map: null }), connector: none, resolveUser }))
    expect(none.sent.map((s) => s.conversationId)).toEqual(['a:raghav', 'a:priya', 'a:eng'])
    expect(res.errors).toEqual([expect.stringMatching(/Accountant Bala \(va2\) has not opened Shadow in Teams/)])
  })

  it('works with no team channels at all (only 1:1 chats)', async () => {
    const connector = fakeConnector()
    const res = await run(
      deps({ reads: fakeReads({ tickets: [ticket({ id: 'n1', lastMessageDirection: 'outgoing' })] }), store: fakeStore({ chats, map: null }), connector, resolveUser }),
    )
    expect(connector.sent.map((s) => s.conversationId)).toEqual(['a:asha'])
    expect(res.written).toBe(1)
  })

  it('one failed escalation copy keeps the claim (no resend), reports it, and points the row at a copy that went out', async () => {
    const store = fakeStore({ chats })
    const connector = fakeConnector()
    vi.mocked(connector.send).mockImplementation(async (_u, conversationId, activity) => {
      if (conversationId === 'a:raghav') throw new Error('Teams said 502')
      const card = activity.attachments![0].content as unknown as Record<string, unknown>
      connector.sent.push({ conversationId, card })
      return { id: `act-${conversationId}` }
    })
    const res = await run(deps({ reads: fakeReads({ tickets: [orphan], created }), store, connector, resolveUser }))
    const ref = `w1@${ist('2026-11-16T10:00:00')}`
    expect(store.rows.get(`escalation:${ref}`)).toMatchObject({ channel_id: 'a:priya', activity_id: 'act-a:priya' })
    expect(store.release).not.toHaveBeenCalledWith('escalation', ref)
    expect(res.errors).toContainEqual(expect.stringMatching(/escalation .* copy to Raghav \(1:1\): Teams said 502/))
  })

  it("when the accountant's own lookup fails, their card waits for the next run: not sent to the Admins, not claimed", async () => {
    const store = fakeStore({ chats })
    const connector = fakeConnector()
    const flaky = async (email: string) => {
      if (email === 'asha@x.in') throw new Error('auth down')
      return people[email] ?? null
    }
    const res = await run(
      deps({ reads: fakeReads({ tickets: [ticket({ id: 'n1', lastMessageDirection: 'outgoing' })] }), store, connector, resolveUser: flaky }),
    )
    expect(connector.sent).toEqual([])
    expect(store.rows.size).toBe(0)
    expect((res.details as { held: { cards: string[] } }).held.cards).toEqual(['Asha: Acme'])
    // Next run, the lookup works again: the card goes to Asha.
    await run(deps({ reads: fakeReads({ tickets: [ticket({ id: 'n1', lastMessageDirection: 'outgoing' })] }), store, connector, resolveUser }))
    expect(connector.sent.map((s) => s.conversationId)).toEqual(['a:asha'])
  })

  it('does no role lookups when there is nothing to send', async () => {
    const lookups = vi.fn(resolveUser)
    const res = await run(deps({ reads: fakeReads({}), store: fakeStore({ chats }), connector: fakeConnector(), resolveUser: lookups }))
    expect(lookups).not.toHaveBeenCalled()
    expect(res.processed).toBe(0)
  })

  const withInterns: Record<string, AppUser> = {
    ...people,
    'radha@x.in': { id: 'u5', email: 'radha@x.in', name: 'Radha', role: 'intern', vaId: null, clientIds: ['c1'] },
    'sofiya@x.in': { id: 'u6', email: 'sofiya@x.in', name: 'Sofiya', role: 'intern', vaId: null, clientIds: ['c1'] },
  }
  const internChats: PersonalChats = { ...chats, 'radha@x.in': chat('a:radha'), 'sofiya@x.in': chat('a:sofiya') }
  const at = (last: string) => ticket({ id: 'w1', openedAt: ist('2026-11-14T10:00:00'), lastMessageAt: ist(last) })

  it('interns first, then the senior: ticket and 60-minute reminder to every intern of the client, 120 minutes to the senior', async () => {
    const store = fakeStore({ chats: internChats })
    const connector = fakeConnector()
    const go = (t: TicketForCard[]) =>
      run(deps({ reads: fakeReads({ tickets: t, created }), store, connector, resolveUser: async (e) => withInterns[e] ?? null }))
    const to = () => connector.sent.splice(0).map((s) => [s.conversationId, s.card.kind, s.card.team])

    await go([ticket({ id: 'new1', lastMessageDirection: 'outgoing' })])
    expect(to()).toEqual([['a:radha', 'ticket', true], ['a:sofiya', 'ticket', true]])
    await go([at('2026-11-16T10:50:00')]) // 70 minutes
    expect(to()).toEqual([['a:radha', 'reminder', true], ['a:sofiya', 'reminder', true]])
    // The same wait an hour later: only the senior hears, once.
    const later = { ...deps({ reads: fakeReads({ tickets: [at('2026-11-16T10:50:00')], created }), store, connector, resolveUser: async (e) => withInterns[e] ?? null }) }
    const res = await run(later, { now: new Date(NOW.getTime() + 60 * 60_000) })
    expect(to()).toEqual([['a:asha', 'escalation', true]])
    expect(res.errors).toEqual([])
    await run(later, { now: new Date(NOW.getTime() + 65 * 60_000) })
    expect(to()).toEqual([])
  })

  it('first seen after 120 minutes with an intern: the intern gets the reminder and the senior the escalation', async () => {
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [waiting], created }), store: fakeStore({ chats: internChats }), connector, resolveUser: async (e) => withInterns[e] ?? null }))
    expect(connector.sent.map((s) => [s.conversationId, s.card.kind]).sort()).toEqual([['a:asha', 'escalation'], ['a:radha', 'reminder'], ['a:sofiya', 'reminder']])
  })

  it('a failed intern lookup: the ticket and the reminder wait (not sent to the senior), and the next run tells the intern', async () => {
    const connector = fakeConnector()
    const store = fakeStore({ chats: internChats })
    let down = true
    const go = () =>
      run(
        deps({
          reads: fakeReads({ tickets: [ticket({ id: 'n1', lastMessageDirection: 'outgoing' }), at('2026-11-16T10:50:00')], created }),
          store,
          connector,
          resolveUser: async (e) => {
            if (down && (e === 'radha@x.in' || e === 'sofiya@x.in')) throw new Error('settings down')
            return withInterns[e] ?? null
          },
        }),
      )
    await go()
    expect(connector.sent).toEqual([])
    down = false
    await go()
    expect(connector.sent.map((s) => `${s.conversationId} ${s.card.kind}`).sort()).toEqual(['a:radha reminder', 'a:radha ticket', 'a:sofiya reminder', 'a:sofiya ticket'])
  })

  it('an intern who has not opened Shadow, or has another client, gets nothing: the senior does', async () => {
    const connector = fakeConnector()
    const only: Record<string, AppUser> = { ...withInterns, 'radha@x.in': { ...withInterns['radha@x.in'], clientIds: ['c2'] } }
    const res = await run(
      deps({
        reads: fakeReads({ tickets: [ticket({ id: 'n1', lastMessageDirection: 'outgoing' })] }),
        store: fakeStore({ chats: { ...chats, 'radha@x.in': chat('a:radha') } }),
        connector,
        resolveUser: async (e) => only[e] ?? null,
      }),
    )
    expect(connector.sent.map((s) => s.conversationId)).toEqual(['a:asha'])
    expect(res.errors).toEqual([])
  })

  it('the Admins get a card only when the client has no accountant to reach, with the full buttons', async () => {
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [orphan], created }), store: fakeStore({ chats }), connector, resolveUser }))
    expect(new Set(connector.sent.map((s) => s.conversationId))).toEqual(new Set(['a:raghav', 'a:priya', 'a:eng']))
    expect(connector.sent.every((s) => s.card.team === false)).toBe(true)
  })

  it('a lookup failure skips that person with a warning and the rest still get cards', async () => {
    const connector = fakeConnector()
    const flaky = async (email: string) => {
      if (email === 'raghav@x.in') throw new Error('auth down')
      return people[email] ?? null
    }
    const res = await run(deps({ reads: fakeReads({ tickets: [orphan], created }), store: fakeStore({ chats }), connector, resolveUser: flaky }))
    expect(connector.sent.filter((s) => s.card.kind === 'escalation').map((s) => s.conversationId)).toEqual(['a:priya', 'a:eng'])
    expect((res.details as { warnings: string[] }).warnings.join('\n')).toMatch(/raghav@x\.in: lookup failed \(auth down\)/)
  })
})

describe('runTeamsNotifyJob waiting tickets', () => {
  // Tickets opened earlier than the "new" window, so only reminders / escalations are in play.
  const waitingTicket = (lastLocal: string, p: Partial<TicketForCard> = {}) =>
    ticket({ id: 'w1', openedAt: ist('2026-11-14T10:00:00'), lastMessageAt: ist(lastLocal), ...p })
  const created = { w1: ist('2026-11-14T10:00:00') }

  it('exports the thresholds', () => {
    expect(REMIND_AFTER_MINUTES).toBe(60)
    expect(ESCALATE_AFTER_MINUTES).toBe(120)
  })

  it('nothing before 60 business minutes', async () => {
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T11:01:00')], created }), store: fakeStore(), connector }))
    expect(connector.sent).toEqual([])
  })

  it('a reminder to the accountant channel at 60 business minutes, no escalation yet', async () => {
    const store = fakeStore()
    const connector = fakeConnector()
    const res = await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T11:00:00')], created }), store, connector }))
    const ref = `w1@${ist('2026-11-16T11:00:00')}`
    expect(connector.sent).toEqual([
      { conversationId: 'ch-va1', card: expect.objectContaining({ kind: 'reminder', waitingMinutes: 60, ref, team: true }) },
    ])
    expect(store.rows.has(`reminder:${ref}`)).toBe(true)
    expect(res.written).toBe(1)
    // Next run: already reminded, still under 120.
    await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T11:00:00')], created }), store, connector }))
    expect(connector.sent).toHaveLength(1)
  })

  it('an escalation to the accountant at 120 business minutes', async () => {
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T10:00:00')], created }), store: fakeStore(), connector }))
    const esc = connector.sent.find((s) => s.card.kind === 'escalation')
    expect(esc).toMatchObject({
      conversationId: 'ch-va1',
      card: { team: true, waitingMinutes: 120, accountants: [{ vaId: 'va1', name: 'Asha' }, { vaId: 'va2', name: 'Bala' }] },
    })
    // No intern: the reminder would reach the same person, so only the escalation goes out.
    expect(connector.sent).toHaveLength(1)
  })

  it('no reminder when the team replied on this ticket, or replied and the council has not read it yet (KRRD 20 Nov)', async () => {
    const connector = fakeConnector()
    const t = waitingTicket('2026-11-16T10:00:00')
    const replies: TeamMessage[] = [
      { clientId: 'c1', at: ist('2026-11-16T10:01:00'), conversationId: 'w1', processed: true },
      { clientId: 'c1', at: ist('2026-11-16T10:01:00'), conversationId: null, processed: false },
    ]
    for (const reply of replies) {
      await run(deps({ reads: fakeReads({ tickets: [t], created, team: [reply] }), store: fakeStore(), connector }))
    }
    expect(connector.sent).toEqual([])
  })

  it('not a reply: a team message the council put on another ticket or judged no_action, another group, or earlier', async () => {
    const team: TeamMessage[] = [
      { clientId: 'c1', at: ist('2026-11-16T10:30:00'), conversationId: 'other-ticket', processed: true },
      { clientId: 'c1', at: ist('2026-11-16T10:31:00'), conversationId: null, processed: true }, // "hello sir" next day: no_action
      { clientId: 'c2', at: ist('2026-11-16T10:30:00'), conversationId: null, processed: false },
      { clientId: 'c1', at: ist('2026-11-16T09:59:00'), conversationId: null, processed: false },
    ]
    for (const m of team) {
      const connector = fakeConnector()
      await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T10:00:00')], created, team: [m] }), store: fakeStore(), connector }))
      expect(connector.sent.map((x) => (x.card as { kind?: string }).kind)).toEqual(['escalation'])
    }
  })

  it('a team reply also stops the escalation at 120 business minutes', async () => {
    const connector = fakeConnector()
    const team: TeamMessage[] = [{ clientId: 'c1', at: ist('2026-11-16T11:00:00'), conversationId: 'w1', processed: true }]
    await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T10:00:00')], created, team }), store: fakeStore(), connector }))
    expect(connector.sent).toEqual([])
  })

  it('waiting does not grow outside business hours (Sat 18:50 to Mon 10:05 is 15 minutes)', async () => {
    const connector = fakeConnector()
    const res = await run(
      deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-14T18:50:00')], created }), store: fakeStore(), connector }),
      { now: new Date(ist('2026-11-16T10:05:00')) },
    )
    expect(connector.sent).toEqual([])
    expect(res.written).toBe(0)
  })

  it('no reminder when the ticket was started after the last client message', async () => {
    const store = fakeStore({
      rows: [
        {
          kind: 'ticket',
          ref_id: 'w1',
          client_id: 'c1',
          channel_id: 'ch-va1',
          activity_id: 'a',
          sent_at: ist('2026-11-14T10:05:00'),
          action: 'started',
          action_by: 'asha@x.in',
          action_at: ist('2026-11-16T10:10:00'),
        },
      ],
    })
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T10:00:00')], created }), store, connector }))
    expect(connector.sent).toEqual([])
  })

  it('a client message after the start re-arms the reminder', async () => {
    const store = fakeStore({
      rows: [
        {
          kind: 'ticket',
          ref_id: 'w1',
          client_id: 'c1',
          channel_id: 'ch-va1',
          activity_id: 'a',
          sent_at: ist('2026-11-14T10:05:00'),
          action: 'started',
          action_by: 'asha@x.in',
          action_at: ist('2026-11-14T10:10:00'),
        },
      ],
    })
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T11:00:00')], created }), store, connector }))
    expect(connector.sent.map((s) => s.card.kind)).toEqual(['reminder'])
  })

  const ref10 = `w1@${ist('2026-11-16T10:00:00')}`
  const row = (p: Partial<NotificationRow> & { kind: NotificationKind; ref_id: string }): NotificationRow => ({
    client_id: 'c1',
    channel_id: 'ch-va1',
    activity_id: 'a',
    sent_at: ist('2026-11-16T11:00:00'),
    action: null,
    action_by: null,
    action_at: null,
    ...p,
  })

  it('Start on the reminder card only (no ticket row): no escalation at 120 minutes', async () => {
    const store = fakeStore({
      rows: [row({ kind: 'reminder', ref_id: ref10, action: 'started', action_by: 'asha@x.in', action_at: ist('2026-11-16T11:05:00') })],
    })
    const connector = fakeConnector()
    const res = await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T10:00:00')], created }), store, connector }))
    expect(connector.sent).toEqual([])
    expect(res.written).toBe(0)
  })

  it('Reassign on the escalation card stops the reminder for that waiting period', async () => {
    const store = fakeStore({
      rows: [
        row({ kind: 'escalation', ref_id: ref10, channel_id: 'ch-esc', action: 'reassigned', action_by: 'admin@x.in', action_at: ist('2026-11-16T11:30:00') }),
      ],
    })
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T10:00:00')], created }), store, connector }))
    expect(connector.sent).toEqual([])
  })

  it('a ping does not count as handled', async () => {
    const store = fakeStore({
      rows: [
        row({ kind: 'reminder', ref_id: ref10, channel_id: 'ch-va1', action: 'pinged', action_by: 'admin@x.in', action_at: ist('2026-11-16T11:30:00') }),
      ],
    })
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T10:00:00')], created }), store, connector }))
    expect(connector.sent.map((s) => s.card.kind)).toEqual(['escalation'])
  })

  it('a Start on an earlier waiting period (older ref) does not stop this one', async () => {
    const oldRef = `w1@${ist('2026-11-14T10:00:00')}`
    const store = fakeStore({
      rows: [row({ kind: 'reminder', ref_id: oldRef, action: 'started', action_at: ist('2026-11-14T12:00:00') })],
    })
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [waitingTicket('2026-11-16T10:00:00')], created }), store, connector }))
    expect(connector.sent.map((s) => s.card.kind)).toEqual(['escalation'])
  })
})

describe('fewer cards (specs/teams-cards-less-noise.md)', () => {
  const at = (local: string) => new Date(ist(local))
  const internUser = {
    id: 'i1', email: 'ira@x.in', name: 'Ira', role: 'intern', vaId: null, clientIds: ['c1'],
  } as unknown as AppUser
  const withIntern = {
    store: fakeStore({ chats: { 'ira@x.in': { conversationId: 'chat-ira', serviceUrl: 'https://s/', name: 'Ira', at: '' } } }),
    resolveUser: async (email: string) => (email === 'ira@x.in' ? internUser : null),
  }

  it('sends nothing outside Mon to Sat 10:00 to 19:00, and the waiting cards go out at 10:00', async () => {
    const reads = fakeReads({ tickets: [ticket({ id: 't1', openedAt: ist('2026-11-14T18:30:00'), lastMessageAt: ist('2026-11-14T16:00:00') })] })
    for (const now of ['2026-11-14T19:05:00', '2026-11-15T12:00:00', '2026-11-16T04:05:00', '2026-11-16T09:59:00']) {
      const connector = fakeConnector()
      const res = await run(deps({ store: fakeStore(), reads, connector }), { now: at(now) })
      expect(connector.sent, now).toEqual([])
      expect(res.details).toMatchObject({ note: CLOSED_HOURS_NOTE })
      expect(res.errors).toEqual([])
    }
    const connector = fakeConnector()
    await run(deps({ store: fakeStore(), reads, connector }), { now: at('2026-11-16T10:00:00') })
    expect(connector.sent.map((s) => s.card.kind)).toEqual(['ticket', 'escalation'])
  })

  it('a ticket created on Saturday night gets its card on Monday morning; an older one does not', async () => {
    const reads = fakeReads({
      tickets: [
        ticket({ id: 'sat', openedAt: ist('2026-11-14T21:00:00'), lastMessageAt: ist('2026-11-14T21:00:00') }),
        ticket({ id: 'fri', openedAt: ist('2026-11-13T12:00:00'), lastMessageDirection: 'outgoing' }),
      ],
    })
    const connector = fakeConnector()
    await run(deps({ store: fakeStore(), reads, connector }), { now: at('2026-11-16T10:00:00') })
    expect(connector.sent.map((s) => [s.card.kind, s.card.id])).toEqual([['ticket', 'sat']])
  })

  it('only a file or an update: the senior hears nothing, at 60 or at 120 minutes', async () => {
    const reads = fakeReads({
      tickets: [ticket({ id: 't1', openedAt: ist('2026-11-10T11:00:00'), lastMessageAt: ist('2026-11-16T10:00:00') })],
      informs: ['t1'],
    })
    const store = fakeStore()
    for (const now of ['2026-11-16T11:30:00', '2026-11-16T12:30:00']) {
      const connector = fakeConnector()
      const res = await run(deps({ store, reads, connector }), { now: at(now) })
      expect(connector.sent, now).toEqual([])
      expect((res.details as { noReplyNeeded: string[] }).noReplyNeeded).toHaveLength(1)
    }
  })

  it('only a file or an update, with an intern: the intern gets the reminder, the senior no escalation', async () => {
    const reads = fakeReads({
      tickets: [ticket({ id: 't1', openedAt: ist('2026-11-10T11:00:00'), lastMessageAt: ist('2026-11-16T10:00:00') })],
      informs: ['t1'],
    })
    const connector = fakeConnector()
    await run(deps({ ...withIntern, reads, connector }), { now: at('2026-11-16T12:30:00') })
    expect(connector.sent.map((s) => [s.conversationId, s.card.kind])).toEqual([['chat-ira', 'reminder']])
  })

  it('when the messages cannot be read the escalation goes out as usual, with a warning', async () => {
    const reads: NotifyReads = {
      ...fakeReads({ tickets: [ticket({ id: 't1', openedAt: ist('2026-11-10T11:00:00'), lastMessageAt: ist('2026-11-16T10:00:00') })] }),
      noReplyNeeded: async () => {
        throw new Error('timeout')
      },
    }
    const connector = fakeConnector()
    const res = await run(deps({ store: fakeStore(), reads, connector }), { now: at('2026-11-16T12:30:00') })
    expect(connector.sent.map((s) => s.card.kind)).toEqual(['escalation'])
    expect((res.details as { warnings: string[] }).warnings[0]).toContain('timeout')
  })

  describe('a serious ticket (tag escalation or complaint)', () => {
    const serious = (p: Partial<TicketForCard> = {}) =>
      ticket({ id: 't1', tag: 'escalation', openedAt: ist('2026-11-02T11:00:00'), lastMessageAt: ist('2026-11-16T10:00:00'), ...p })
    /** The fake store stamps NOW; the job compares days, so stamp each claim with the run's own time. */
    const stamped = () => {
      const store = fakeStore()
      const claim = store.claim
      let now = NOW
      store.claim = async (r) => {
        const ok = await claim(r)
        if (ok) store.rows.get(`${r.kind}:${r.ref_id}`)!.sent_at = now.toISOString()
        return ok
      }
      return { store, set: (d: Date) => (now = d) }
    }
    const days = async (reads: NotifyReads, times: string[]) => {
      const { store, set } = stamped()
      const out: [string, unknown, unknown][] = []
      for (const t of times) {
        set(at(t))
        const connector = fakeConnector()
        await run(deps({ store, reads, connector }), { now: at(t) })
        for (const s of connector.sent) out.push([t.slice(5, 16), s.card.kind, !!s.card.repeat])
      }
      return out
    }

    it('is escalated, then repeated once each business day, also after 7 days, but not on Sunday', async () => {
      const got = await days(fakeReads({ tickets: [serious()] }), [
        '2026-11-16T12:05:00', '2026-11-16T15:00:00', '2026-11-17T10:00:00', '2026-11-17T10:05:00', '2026-11-22T12:00:00', '2026-11-30T10:00:00',
      ])
      expect(got).toEqual([
        ['11-16T12:05', 'escalation', false],
        ['11-17T10:00', 'escalation', true],
        ['11-30T10:00', 'escalation', true],
      ])
    })

    it('stops when anyone on the team wrote in the group, even if the council put it on another ticket', async () => {
      const team = [{ clientId: 'c1', at: ist('2026-11-17T09:00:00'), conversationId: 'other', processed: true }]
      const got = await days(fakeReads({ tickets: [serious()], team }), ['2026-11-18T10:00:00', '2026-11-30T10:00:00'])
      // Not answered on this ticket, so the first escalation still goes out once; there is no daily repeat after it.
      expect(got).toEqual([['11-18T10:00', 'escalation', false]])
    })

    it('when our replies cannot be read, the repeat waits and other cards still go out', async () => {
      const other = ticket({ id: 't2', openedAt: ist('2026-11-10T11:00:00'), lastMessageAt: ist('2026-11-16T10:00:00') })
      const reads: NotifyReads = {
        ...fakeReads({ tickets: [serious({ lastMessageAt: ist('2026-11-02T10:00:00') }), other] }),
        teamWroteSince: async () => {
          throw new Error('timeout')
        },
      }
      const connector = fakeConnector()
      const res = await run(deps({ store: fakeStore(), reads, connector }), { now: at('2026-11-16T12:30:00') })
      expect(connector.sent.map((s) => s.card.id)).toEqual(['t2'])
      expect((res.details as { warnings: string[] }).warnings[0]).toContain('timeout')
    })

    it('a normal ticket is never repeated, and an old one gets no card', async () => {
      const got = await days(fakeReads({ tickets: [serious({ tag: 'neutral' })] }), ['2026-11-16T12:05:00', '2026-11-17T10:00:00', '2026-11-30T10:00:00'])
      expect(got.filter(([, kind]) => kind === 'escalation')).toEqual([['11-16T12:05', 'escalation', false]])
    })

    it('a Start click does not silence it, and a last message that is only a file does not either', async () => {
      const { store } = stamped()
      const t = serious({ lastMessageAt: ist('2026-11-16T10:00:00') })
      store.rows.set('ticket:t1', {
        kind: 'ticket', ref_id: 't1', client_id: 'c1', channel_id: 'x', activity_id: 'a', sent_at: ist('2026-11-02T11:00:00'),
        action: 'started', action_by: 'Asha', action_at: ist('2026-11-16T10:30:00'),
      })
      const connector = fakeConnector()
      await run(deps({ store, reads: fakeReads({ tickets: [t], informs: ['t1'] }), connector }), { now: at('2026-11-16T12:30:00') })
      expect(connector.sent.map((s) => s.card.kind)).toEqual(['escalation'])
    })
  })
})

describe('a client asks for a call (specs/call-requests.md)', () => {
  const at = (local: string) => new Date(ist(local))
  const SVC = 'https://smba.trafficmanager.net/in/'
  const chat = (id: string) => ({ conversationId: id, serviceUrl: SVC, name: null, at: '' })
  const people: Record<string, unknown> = {
    'ira@x.in': { id: 'i1', email: 'ira@x.in', name: 'Ira', role: 'intern', vaId: null, clientIds: ['c1'] },
    'asha@x.in': { id: 'u1', email: 'asha@x.in', name: 'Asha', role: 'senior_accountant', vaId: 'va1' },
  }
  const resolveUser = async (email: string) => (people[email] ?? null) as AppUser | null
  const bothChats = { 'ira@x.in': chat('chat-ira'), 'asha@x.in': chat('chat-asha') }
  const sentTo = (c: { sent: Sent[] }) => c.sent.map((s) => [s.conversationId, s.card.kind, !!s.card.urgent])
  /** Stamps claims with the run's own time, since the job compares it with the time of the request. */
  const stampedStore = (chats: PersonalChats) => {
    const store = fakeStore({ chats })
    const claim = store.claim
    let now = NOW
    store.claim = async (r) => {
      const ok = await claim(r)
      if (ok) store.rows.get(`${r.kind}:${r.ref_id}`)!.sent_at = now.toISOString()
      return ok
    }
    return { store, set: (d: Date) => (now = d) }
  }
  const runAt = async (s: ReturnType<typeof stampedStore>, reads: NotifyReads, time: string) => {
    s.set(at(time))
    const connector = fakeConnector()
    const res = await run(deps({ store: s.store, reads, connector, resolveUser }), { now: at(time) })
    return { sent: sentTo(connector), connector, res }
  }
  const asked = ist('2026-11-16T11:30:00')
  const calls = { t1: asked }
  const old = { openedAt: ist('2026-11-10T11:00:00') }

  it('a new ticket: one urgent card to the intern and one to the senior, no ordinary card, and not again', async () => {
    const reads = fakeReads({ tickets: [ticket({ id: 't1' })], calls })
    const s = stampedStore(bothChats)
    expect((await runAt(s, reads, '2026-11-16T11:46:00')).sent).toEqual([
      ['chat-ira', 'ticket', true],
      ['chat-asha', 'escalation', true],
    ])
    expect([...s.store.rows.keys()].sort()).toEqual([`escalation:t1@${asked}#call`, `reminder:t1@${asked}#call`, 'ticket:t1'])
    expect((await runAt(s, reads, '2026-11-16T11:51:00')).sent).toEqual([])
  })

  it('an existing ticket: urgent at once, one per request, and the ordinary cards still follow', async () => {
    const reads = fakeReads({ tickets: [ticket({ id: 't1', ...old })], calls })
    const s = stampedStore(bothChats)
    expect((await runAt(s, reads, '2026-11-16T11:46:00')).sent).toEqual([
      ['chat-ira', 'reminder', true],
      ['chat-asha', 'escalation', true],
    ])
    expect((await runAt(s, reads, '2026-11-16T11:51:00')).sent).toEqual([])
    expect((await runAt(s, reads, '2026-11-16T12:31:00')).sent).toEqual([['chat-ira', 'reminder', false]])
    expect((await runAt(s, reads, '2026-11-16T13:31:00')).sent).toEqual([['chat-asha', 'escalation', false]])
  })

  it('an ordinary ticket card that went out first (a failed read, or a run in between) never blocks the urgent ones', async () => {
    const s = stampedStore(bothChats)
    const tickets = [ticket({ id: 't1' })]
    const failing: NotifyReads = {
      ...fakeReads({ tickets }),
      callRequests: async () => {
        throw new Error('timeout')
      },
    }
    const first = await runAt(s, failing, '2026-11-16T11:46:00')
    expect(first.sent).toEqual([['chat-ira', 'ticket', false]])
    expect((first.res.details as { warnings: string[] }).warnings[0]).toContain('timeout')
    expect((await runAt(s, fakeReads({ tickets, calls }), '2026-11-16T11:51:00')).sent).toEqual([
      ['chat-ira', 'reminder', true],
      ['chat-asha', 'escalation', true],
    ])
  })

  it('a failed lookup of the senior: the intern hears now, the senior on the next run', async () => {
    const reads = fakeReads({ tickets: [ticket({ id: 't1' })], calls })
    const s = stampedStore(bothChats)
    s.set(at('2026-11-16T11:46:00'))
    const connector = fakeConnector()
    const flaky = async (email: string) => {
      if (email === 'asha@x.in') throw new Error('auth down')
      return resolveUser(email)
    }
    await run(deps({ store: s.store, reads, connector, resolveUser: flaky }), { now: at('2026-11-16T11:46:00') })
    expect(sentTo(connector)).toEqual([['chat-ira', 'ticket', true]])
    expect((await runAt(s, reads, '2026-11-16T11:51:00')).sent).toEqual([['chat-asha', 'escalation', true]])
  })

  it('a failed send to the senior is tried again without a second card to the intern', async () => {
    const reads = fakeReads({ tickets: [ticket({ id: 't1' })], calls })
    const s = stampedStore(bothChats)
    s.set(at('2026-11-16T11:46:00'))
    const connector = fakeConnector((card) => card.kind === 'escalation')
    await run(deps({ store: s.store, reads, connector, resolveUser }), { now: at('2026-11-16T11:46:00') })
    expect(sentTo(connector)).toEqual([['chat-ira', 'ticket', true]])
    expect((await runAt(s, reads, '2026-11-16T11:51:00')).sent).toEqual([['chat-asha', 'escalation', true]])
  })

  it('with no intern in Teams the senior gets one card', async () => {
    const s = stampedStore({ 'asha@x.in': chat('chat-asha') })
    const reads = fakeReads({ tickets: [ticket({ id: 't1' })], calls })
    expect((await runAt(s, reads, '2026-11-16T11:46:00')).sent).toEqual([['chat-asha', 'ticket', true]])
    expect((await runAt(s, reads, '2026-11-16T11:51:00')).sent).toEqual([])
  })

  it('an unpaid bill ticket is alerted too, though it is not waiting on us', async () => {
    const reads = fakeReads({ bills: [ticket({ id: 't1', ...old })], calls })
    expect((await runAt(stampedStore(bothChats), reads, '2026-11-16T11:46:00')).sent).toHaveLength(2)
  })

  it('goes out before every other card', async () => {
    const tickets = [ticket({ id: 'a', ...old, lastMessageAt: ist('2026-11-16T10:00:00') }), ticket({ id: 't1' })]
    const { connector } = await runAt(stampedStore({ 'asha@x.in': chat('chat-asha') }), fakeReads({ tickets, calls }), '2026-11-16T12:10:00')
    expect(connector.sent.map((x) => x.card.id)).toEqual(['t1', 'a'])
  })

  it('waits for business hours, then goes out at 10:00', async () => {
    const night = ist('2026-11-16T20:00:00')
    const reads = fakeReads({ tickets: [ticket({ id: 't1', ...old, lastMessageAt: night })], calls: { t1: night } })
    const s = stampedStore(bothChats)
    expect((await runAt(s, reads, '2026-11-16T20:20:00')).sent).toEqual([])
    expect((await runAt(s, reads, '2026-11-17T10:00:00')).sent).toHaveLength(2)
  })

  it('two runs at the same time send it once', async () => {
    const reads = fakeReads({ tickets: [ticket({ id: 't1' })], calls })
    const s = stampedStore(bothChats)
    const [x, y] = await Promise.all([runAt(s, reads, '2026-11-16T11:46:00'), runAt(s, reads, '2026-11-16T11:46:00')])
    expect([...x.sent, ...y.sent].sort()).toEqual([
      ['chat-asha', 'escalation', true],
      ['chat-ira', 'ticket', true],
    ])
  })

  it('a closed ticket updates the shared card once, through its ticket row', async () => {
    const row = (kind: NotificationKind, ref: string, action: 'closed' | null): NotificationRow => ({
      kind, ref_id: ref, client_id: 'c1', channel_id: 'chat-ira', activity_id: 'act-9', sent_at: asked,
      action, action_by: action ? 'Ira' : null, action_at: action ? asked : null,
    })
    const ref = `t1@${asked}#call`
    const store = fakeStore({ rows: [row('ticket', 't1', 'closed'), row('reminder', ref, null)] })
    store.recordAction = vi.fn(async () => {})
    const connector = fakeConnector()
    connector.update = vi.fn(async () => {})
    const closed: ClosedTicketCard[] = [
      { kind: 'reminder', refId: ref, channelId: 'chat-ira', activityId: 'act-9', ticket: ticket({ id: 't1', status: 'closed' }), closedAt: NOW.toISOString(), closedBy: 'person' },
    ]
    await run(deps({ store, reads: fakeReads({ closed }), connector }))
    expect(connector.update).not.toHaveBeenCalled()
    expect(store.recordAction).toHaveBeenCalledWith('reminder', ref, 'closed', 'shadow', NOW.toISOString())
  })
})

describe('onlyInforms: what the client wrote since our last message', () => {
  const TEAM = new Set(['9000000009'])
  const c = (body: string) => ({ body, direction: 'incoming', sender_phone: '+91 98000 00001' })
  const us = (body: string) => ({ body, direction: 'incoming', sender_phone: '+91 90000 00009' }) // from a personal number
  it('files and updates only; one real request among them is enough to need a reply', () => {
    const photo = c('[File shared: 3AD1.jpg]')
    expect(onlyInforms([photo, photo, us('Please send the cash book photos')], TEAM, true)).toBe(true)
    expect(onlyInforms([photo, c('Please file the 3B'), us('Noted')], TEAM, true)).toBe(false)
    // Asked before our last message: we have written since.
    expect(onlyInforms([photo, us('Filed, please share the photos'), c('Please file the 3B')], TEAM, true)).toBe(true)
  })
  it('"Yes" to our question needs us; "Thanks" does not', () => {
    expect(onlyInforms([c('Yes'), us('Shall we file GSTR-1?')], TEAM, true)).toBe(false)
    expect(onlyInforms([c('Thanks'), us('Shall we file GSTR-1?')], TEAM, true)).toBe(true)
  })
  it('in doubt it needs a reply: nothing read, or older messages not read', () => {
    expect(onlyInforms([], TEAM, true)).toBe(false)
    expect(onlyInforms([c('[File shared: a.jpg]')], TEAM, false)).toBe(false)
  })
  it('a holding reply answers nothing: the question before it still needs a reply', () => {
    const file = c('[File shared: working.xlsx]')
    expect(onlyInforms([file, us('Will check and revert'), c('Why is GST so high? Please check')], TEAM, true)).toBe(false)
    expect(onlyInforms([file, us('Will check and revert'), file, us('Shared the GSTR-1')], TEAM, true)).toBe(true)
  })
  it('an automatic touch is not our message', () => {
    expect(onlyInforms([c('[File shared: a.jpg]'), { ...us(FIRST_TOUCH_OFFICE.query) }, c('Please file the 3B')], TEAM, true)).toBe(false)
  })
})

describe('runTeamsNotifyJob lost claims (activity_id null)', () => {
  const lost = (kind: NotificationKind, ref: string, minutesAgo: number): NotificationRow => ({
    kind,
    ref_id: ref,
    client_id: 'c1',
    channel_id: 'ch-va1',
    activity_id: null,
    sent_at: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(),
    action: null,
    action_by: null,
    action_at: null,
  })

  it('retries a ticket claim older than 15 minutes that never got an activity id', async () => {
    const store = fakeStore({ rows: [lost('ticket', 't1', 20)] })
    const connector = fakeConnector()
    const res = await run(deps({ reads: fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] }), store, connector }))
    expect(store.released).toEqual(['ticket:t1'])
    expect(connector.sent).toHaveLength(1)
    expect(store.rows.get('ticket:t1')?.activity_id).toBe('act-1')
    expect(res.details).toMatchObject({ cards: [expect.objectContaining({ ref: 't1', status: 'sent', retry: true })] })
  })

  it('leaves a fresh claim (under 15 minutes) alone: it may still be sending', async () => {
    const store = fakeStore({ rows: [lost('ticket', 't1', 5)] })
    const connector = fakeConnector()
    await run(deps({ reads: fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] }), store, connector }))
    expect(store.released).toEqual([])
    expect(connector.sent).toEqual([])
  })

  it('retries a lost reminder, and never a row someone clicked', async () => {
    const waiting = ticket({ id: 'w1', openedAt: ist('2026-11-14T10:00:00'), lastMessageAt: ist('2026-11-16T11:00:00') })
    const ref = `w1@${ist('2026-11-16T11:00:00')}`
    const reads = fakeReads({ tickets: [waiting], created: { w1: ist('2026-11-14T10:00:00') } })
    const first = fakeStore({ rows: [lost('reminder', ref, 30)] })
    const connector = fakeConnector()
    await run(deps({ reads, store: first, connector }))
    expect(connector.sent.map((s) => s.card.kind)).toEqual(['reminder'])

    const clicked = fakeStore({ rows: [{ ...lost('reminder', ref, 30), action: 'pinged', action_at: NOW.toISOString() }] })
    const c2 = fakeConnector()
    await run(deps({ reads, store: clicked, connector: c2 }))
    expect(c2.sent).toEqual([])
  })

  it('does not release when another run re-claimed the row after it was read', async () => {
    const store = fakeStore({ rows: [lost('ticket', 't1', 20)] })
    const realGet = store.get
    let reads = 0
    store.get = async (kind, ref) => {
      // The second read (in sendOne) sees a newer claim by another run.
      if (kind === 'ticket' && ref === 't1' && ++reads === 2) return { ...lost('ticket', 't1', 0) }
      return realGet(kind, ref)
    }
    const connector = fakeConnector()
    const res = await run(deps({ reads: fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] }), store, connector }))
    expect(store.released).toEqual([])
    expect(connector.sent).toEqual([])
    expect(res.details).toMatchObject({ cards: [expect.objectContaining({ ref: 't1', status: 'already_sent' })] })
  })

  it('dry run lists the retry but releases nothing', async () => {
    const store = fakeStore({ rows: [lost('ticket', 't1', 20)] })
    const res = await run(
      deps({ reads: fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] }), store, connector: fakeConnector() }),
      { write: false },
    )
    expect(store.released).toEqual([])
    expect(res.details).toMatchObject({ cards: [expect.objectContaining({ ref: 't1', status: 'would_send', retry: true })] })
  })
})

describe('runTeamsNotifyJob row limits', () => {
  it('a read that hits its row limit shows in details.warnings, not errors', async () => {
    const reads = fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] })
    const realWaiting = reads.waitingTickets
    reads.waitingTickets = async (clients, o) => {
      o.warn?.(rowLimitWarning('waiting tickets'))
      return realWaiting(clients, o)
    }
    const res = await run(deps({ reads, store: fakeStore(), connector: fakeConnector() }))
    expect(res.errors).toEqual([])
    expect(res.written).toBe(1)
    expect(res.details).toMatchObject({ warnings: ['waiting tickets: hit the 500-row limit, newest may be missing'] })
  })

  it('supabaseNotifyReads warns when a query returns exactly MAX_ROWS rows', async () => {
    const conversations = Array.from({ length: MAX_ROWS }, (_, i) => ({
      id: `t${i}`,
      client_id: 'c1',
      status: 'open',
      opened_at: ist('2026-11-16T09:00:00'),
      created_at: ist('2026-11-16T09:00:00'),
      last_message_at: ist('2026-11-16T09:00:00'),
      last_message_direction: 'incoming',
      va_id: 'va1',
      sla_breached: false,
      title: null,
      summary: 's',
      tag: null,
    }))
    const db = createFakeSupabase({ conversations, vas: [{ va_id: 'va1', va_name: 'Asha' }] }).client as unknown as SupabaseClient<Database>
    const reads = supabaseNotifyReads(db)
    const warnings: string[] = []
    const out = await reads.waitingTickets(CLIENTS, { lastMessageSince: ist('2026-11-10T00:00:00'), warn: (l) => warnings.push(l) })
    expect(out).toHaveLength(MAX_ROWS)
    expect(warnings).toEqual(['waiting tickets: hit the 500-row limit, newest may be missing'])

    const fewer = supabaseNotifyReads(
      createFakeSupabase({ conversations: conversations.slice(1), vas: [] }).client as unknown as SupabaseClient<Database>,
    )
    const none: string[] = []
    await fewer.waitingTickets(CLIENTS, { lastMessageSince: ist('2026-11-10T00:00:00'), warn: (l) => none.push(l) })
    expect(none).toEqual([])
  })

  it('supabaseNotifyReads waitingTickets leaves out an unpaid bill the client said "ok" to (isWaitingOnUs)', async () => {
    const opened = ist('2026-11-16T09:00:00')
    const row = (id: string, openedBy: string) => ({
      id,
      client_id: 'c1',
      status: 'open',
      opened_at: opened,
      opened_by: openedBy,
      created_at: opened,
      last_message_at: ist('2026-11-16T10:00:00'),
      last_message_direction: 'incoming',
      va_id: 'va1',
      sla_breached: false,
      title: null,
      summary: 's',
      tag: null,
    })
    const db = createFakeSupabase({
      conversations: [row('bill', 'outgoing'), row('asked', 'incoming')],
      client_messages: [{ conversation_id: 'bill', message_timestamp: opened, body: 'Pay online: https://rzp.io/rzp/Bill1' }],
      renewal_jobs: [
        { billing_period: '2026-11-01', zoho_estimate_number: 'QT-1', razorpay_short_url: 'https://rzp.io/rzp/Bill1', paid_at: null, payment_date: null },
      ],
      vas: [{ va_id: 'va1', va_name: 'Asha' }],
    }).client as unknown as SupabaseClient<Database>
    const out = await supabaseNotifyReads(db).waitingTickets(CLIENTS, { lastMessageSince: ist('2026-11-10T00:00:00') })
    expect(out.map((t) => t.id)).toEqual(['asked'])
  })
})

describe('runTeamsNotifyJob modes and limits', () => {
  it('dry run claims nothing, sends nothing and lists every card', async () => {
    const store = fakeStore()
    const connector = fakeConnector()
    const res = await run(
      deps({
        reads: fakeReads({ tickets: [ticket({ id: 't1', lastMessageDirection: 'outgoing' })] }),
        store,
        connector,
      }),
      { write: false },
    )
    expect(res.dryRun).toBe(true)
    expect(store.claim).not.toHaveBeenCalled()
    expect(connector.send).not.toHaveBeenCalled()
    expect(res.details).toMatchObject({
      cards: [
        { kind: 'ticket', ref: 't1', channel: 'Asha', client: 'Acme', status: 'would_send' },
      ],
    })
  })

  it('dry run works without the bot env', async () => {
    const res = await run(deps({ reads: fakeReads({}), store: fakeStore(), connector: null }), { write: false })
    expect(res.errors).toEqual([])
  })

  it('sends at most 25 cards a run and lists the rest as deferred', async () => {
    const tickets = Array.from({ length: 30 }, (_, i) => ticket({ id: `t${i}`, lastMessageDirection: 'outgoing' }))
    const store = fakeStore()
    const connector = fakeConnector()
    const d = deps({ reads: fakeReads({ tickets }), store, connector })
    const res = await run(d)
    expect(MAX_SENDS_PER_RUN).toBe(25)
    expect(connector.sent).toHaveLength(25)
    expect(res.written).toBe(25)
    expect(res.details).toMatchObject({ deferred: { count: 5 } })
    await run(d)
    expect(connector.sent).toHaveLength(30)
  })

  it('no channel map: no sends, one error, not fatal', async () => {
    const connector = fakeConnector()
    const res = await run(
      deps({ reads: fakeReads({ tickets: [ticket({ id: 't1' })] }), store: fakeStore({ map: null }), connector }),
    )
    expect(connector.send).not.toHaveBeenCalled()
    expect(res.errors).toEqual([])
    expect((res.details as { note: string }).note).toBe(NO_CHANNELS_ERROR)
    expect(res.fatal).toBeUndefined()
  })

  it('write mode without the bot env is fatal', async () => {
    const res = await run(deps({ reads: fakeReads({}), store: fakeStore(), connector: null }))
    expect(res.fatal).toBe(true)
    expect(res.errors).toEqual([NO_CONNECTOR_ERROR])
  })
})
