import { describe, expect, it, vi } from 'vitest'
import { BUDGET_MS, runTicketCheckJob, type TicketCheckDetails } from './job'
import type { TicketCheckStore } from './store'
import type { ChatMessage, CheckVote, OpenTicket } from './types'

const ticket = (id: string, o: Partial<OpenTicket> = {}): OpenTicket => ({
  id,
  clientId: 'c1',
  clientName: 'Alpha',
  title: `Title ${id}`,
  summary: 'Summary.',
  openedAt: '2026-12-20T10:00:00Z',
  openedBy: 'incoming',
  lastMessageAt: '2026-12-22T10:00:00Z',
  updatedAt: '2026-12-22T10:00:00Z',
  closedBefore: null,
  ...o,
})
const filed: ChatMessage = { id: 'm-1', at: '2026-12-22T10:00:00Z', sender: 'A', direction: 'outgoing', body: 'GSTR-1 filed', ticketId: 't1' }

function fakeStore(tickets: OpenTicket[], o: Partial<TicketCheckStore> = {}) {
  const store = {
    openTickets: vi.fn(async () => tickets),
    billTicketIds: vi.fn(async () => new Set<string>()),
    chat: vi.fn(async () => ({ messages: [filed], trimmed: false, readUpTo: filed.at })),
    close: vi.fn(async () => true),
    ...o,
  }
  return store satisfies TicketCheckStore
}
const done: CheckVote = { status: 'done', proof: 'm1', reason: 'Return filed' }
const open: CheckVote = { status: 'open', proof: null, reason: 'Pending' }
const now = () => new Date('2026-12-23T12:00:00Z')
const base = { teamNumbers: new Set<string>(), now }
const details = (r: { details?: unknown }) => r.details as TicketCheckDetails

describe('runTicketCheckJob', () => {
  it('a dry run reports what it would close and writes nothing', async () => {
    const store = fakeStore([ticket('t1')])
    const r = await runTicketCheckJob({ write: false }, { ...base, store, vote: async () => done })
    expect(store.close).not.toHaveBeenCalled()
    expect(r).toMatchObject({ dryRun: true, processed: 1, written: 0, errors: [] })
    expect(details(r).tickets).toEqual([
      { id: 't1', client: 'Alpha', title: 'Title t1', status: 'done', reason: 'Return filed', proof: 'GSTR-1 filed', closed: false },
    ])
  })

  it('a write run closes only the sure ones, with the proof in the summary', async () => {
    const store = fakeStore([ticket('t1'), ticket('t2')])
    const r = await runTicketCheckJob({ write: true }, { ...base, store, vote: async (_w, p) => (p.includes('Title: Title t1') ? done : open) })
    expect(store.close).toHaveBeenCalledTimes(1)
    expect(store.close).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }), {
      closedAt: '2026-12-23T12:00:00.000Z',
      readUpTo: filed.at,
      summary: expect.stringMatching(/^Summary\.\n\nClosed by Shadow's evening check.*GSTR-1 filed/),
    })
    expect(r.written).toBe(1)
    expect(details(r).tickets.map((t) => [t.id, t.status, t.closed])).toEqual([['t1', 'done', true], ['t2', 'open', false]])
  })

  it('a ticket that changed during the check is not closed and is listed as not sure', async () => {
    const store = fakeStore([ticket('t1')], { close: async () => false })
    const r = await runTicketCheckJob({ write: true }, { ...base, store, vote: async () => done })
    expect(r.written).toBe(0)
    expect(details(r).tickets[0]).toMatchObject({ status: 'not_sure', closed: false, proof: null })
  })

  it('one failed ticket stays open, is listed as not checked and does not stop the rest', async () => {
    const store = fakeStore([ticket('t1'), ticket('t2')])
    const vote = vi.fn(async (_w: string, p: string) => {
      if (p.includes('Title: Title t1')) throw new Error('model down')
      return open
    })
    const r = await runTicketCheckJob({ write: true }, { ...base, store, vote })
    expect(r.errors).toEqual(['t1: model down'])
    expect(r.fatal).toBeUndefined()
    expect(details(r)).toMatchObject({ notChecked: ['t1'], tickets: [{ id: 't2' }] })
    expect(store.close).not.toHaveBeenCalled()
  })

  it('is fatal when every ticket failed, fine when there are none', async () => {
    const vote = async () => { throw new Error('x') }
    expect((await runTicketCheckJob({ write: false }, { ...base, store: fakeStore([ticket('t1')]), vote })).fatal).toBe(true)
    expect((await runTicketCheckJob({ write: false }, { ...base, store: fakeStore([]), vote })).fatal).toBeUndefined()
  })

  it('leaves bill tickets to the payment', async () => {
    const vote = vi.fn(async () => done)
    const store = fakeStore([ticket('bill')], { billTicketIds: async () => new Set(['bill']) })
    const r = await runTicketCheckJob({ write: true }, { ...base, store, vote })
    expect(vote).not.toHaveBeenCalled()
    expect(details(r)).toEqual({ tickets: [], notChecked: [], bills: ['bill'] })
    expect(r.fatal).toBeUndefined()
  })

  it('when bills cannot be looked up, tickets our side opened are not checked and not closed', async () => {
    const store = fakeStore([ticket('maybe-bill', { openedBy: 'outgoing' }), ticket('t1')], { billTicketIds: async () => { throw new Error('db') } })
    const r = await runTicketCheckJob({ write: true }, { ...base, store, vote: async () => done })
    expect(details(r).notChecked).toEqual(['maybe-bill'])
    expect(store.close).toHaveBeenCalledTimes(1)
    expect(r.errors).toEqual(['bills: db'])
  })

  it('tells the models only about the same client\'s other tickets', async () => {
    const prompts: string[] = []
    const store = fakeStore([ticket('t1'), ticket('t2'), ticket('t3', { clientId: 'c2', title: 'Secret other client' })])
    await runTicketCheckJob({ write: false }, { ...base, store, vote: async (_w, p) => { prompts.push(p); return open } })
    const p1 = prompts.find((p) => p.includes('Title: Title t1'))!
    expect(p1).toContain('- Title t2')
    expect(p1).not.toContain('Secret other client')
  })

  it('stops starting tickets when the time budget is used', async () => {
    let t = 0
    const clock = () => new Date(Date.parse('2026-12-23T12:00:00Z') + t)
    const store = fakeStore(Array.from({ length: 10 }, (_, i) => ticket(`t${i}`)))
    const r = await runTicketCheckJob({ write: false }, { ...base, now: clock, store, vote: async () => { t = BUDGET_MS; return open } })
    expect(details(r).tickets.length + details(r).notChecked.length).toBe(10)
    expect(details(r).notChecked.length).toBeGreaterThan(0)
    expect(r.errors.at(-1)).toMatch(/time budget/)
  })
})
