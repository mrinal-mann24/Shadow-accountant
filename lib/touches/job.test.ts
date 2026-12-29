import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { createFakeSupabase } from '@/lib/data/testing/fake-supabase'
import { CLAIM_BUDGET_MS, classifyItems, messagesToLabel, runTouchesJob, touchesMode, withoutShadow, type TouchesJobDeps } from './job'
import { emptyLedger, parseLedger, serialiseLedger } from './ledger'
import type { TouchSender } from './sender'
import {
  ledgerReadable,
  officeNumberFor,
  supabaseTouchesStore,
  toTouchMessage,
  type StoredLedger,
  type TouchClient,
  type TouchesStore,
} from './store'
import { FIRST_TOUCH_OFFICE } from './templates'
import { MAX_SENDS_PER_RUN, type Ledger, type TouchLabel, type TouchMessage } from './types'

// Thursday 3 Dec 2026, 11:30 IST: office hours.
const NOW = new Date('2026-12-03T06:00:00Z')
const ENABLED_AT = '2026-12-01T00:00:00Z'
const ago = (min: number, from = NOW) => new Date(from.getTime() - min * 60_000).toISOString()
const later = (min: number, from = NOW) => new Date(from.getTime() + min * 60_000)

const client = (id: string, o: Partial<TouchClient> = {}): TouchClient => ({
  clientId: id,
  clientName: `Client ${id}`,
  vaId: 'va1',
  whatsappGroupId: '120363000000000001',
  ...o,
})

const msg = (id: string, clientId: string, at: string, body: string, from: TouchMessage['from'] = 'client'): TouchMessage => ({
  id,
  clientId,
  at,
  body,
  messageType: 'chat',
  from,
})

/** In-memory TouchesStore with a compare-and-swap ledger row (rev changes on every write). */
function fakeStore(init: {
  clients?: TouchClient[]
  messages?: TouchMessage[]
  ledger?: Ledger | string | null
  office?: Record<string, string>
  enabled?: { clientIds: string[]; enabledAt: string } | null
}) {
  const clients = init.clients ?? [client('c1')]
  let row: { value: string; rev: string } | null =
    init.ledger === undefined || init.ledger === null
      ? null
      : { value: typeof init.ledger === 'string' ? init.ledger : serialiseLedger(init.ledger), rev: 'r0' }
  let n = 0
  const state = {
    messages: init.messages ?? [],
    saves: 0,
    /** Next saveLedger calls answer "lost race" while this is above 0. */
    loseNext: 0,
    current: (): Ledger => parseLedger(row?.value ?? null),
  }
  const store: TouchesStore = {
    enabled: async () => (init.enabled === undefined ? { clientIds: clients.map((c) => c.clientId), enabledAt: ENABLED_AT } : init.enabled),
    clients: async (ids) => clients.filter((c) => ids.includes(c.clientId)),
    messages: async (ids, since) => state.messages.filter((m) => ids.includes(m.clientId) && m.at >= since),
    ledger: async (): Promise<StoredLedger> => {
      if (!row) return { ledger: emptyLedger(), rev: null, exists: false, readable: true }
      const ledger = parseLedger(row.value)
      return { ledger, rev: row.rev, exists: true, readable: ledgerReadable(row.value, ledger) }
    },
    saveLedger: async (next, prev) => {
      if (state.loseNext > 0) {
        state.loseNext--
        row = row ? { ...row, rev: `other${++n}` } : { value: serialiseLedger(emptyLedger()), rev: `other${++n}` }
        return null
      }
      if ((row?.rev ?? null) !== prev.rev || Boolean(row) !== prev.exists) return null
      row = { value: serialiseLedger(next), rev: `r${++n}` }
      state.saves++
      return { ledger: next, rev: row.rev, exists: true, readable: true }
    },
    officeNumber: async (vaId) => (vaId ? (init.office?.[vaId] ?? null) : null),
  }
  return { store, state }
}

function fakeSender(o: { fail?: boolean; onSend?: () => void; status?: 'sent' | 'shadow'; problem?: string } = {}) {
  const calls: Parameters<TouchSender['send']>[0][] = []
  const sender: TouchSender = {
    check: () => o.problem ?? null,
    send: async (t) => {
      calls.push(t)
      o.onSend?.()
      if (o.fail) throw new Error('periskope: send failed with status 502')
      return o.status === 'shadow' ? { status: 'shadow' } : { status: 'sent', providerId: `p${calls.length}` }
    },
  }
  return { sender, calls }
}

/** Labels every item 'query' unless listed. */
function fakeClassify(labels: Record<string, TouchLabel> = {}) {
  const calls: string[][] = []
  const classify: NonNullable<TouchesJobDeps['classify']> = async (items) => {
    calls.push(items.map((i) => i.id))
    return new Map(items.map((i) => [i.id, labels[i.id] ?? 'query']))
  }
  return { classify, calls }
}

type Detail = {
  mode: string
  sending: boolean
  labels: string
  notes: string[]
  lostRace?: boolean
  clients: { clientId: string; planned: { kind: string; messageId: string; text: string }[]; sent: { status: string; error?: string }[]; skipped: { messageId: string; reason: string }[] }[]
}
const details = (r: { details?: unknown }) => r.details as Detail

afterEach(() => vi.unstubAllEnvs())

describe('touchesMode', () => {
  it('fails closed: only shadow and live count', () => {
    expect(touchesMode(undefined)).toBe('off')
    expect(touchesMode('')).toBe('off')
    expect(touchesMode('LIVE ')).toBe('live')
    expect(touchesMode('shadow')).toBe('shadow')
    expect(touchesMode('on')).toBe('off')
    expect(touchesMode('true')).toBe('off')
  })

  it('reads TOUCHES_MODE at call time', () => {
    vi.stubEnv('TOUCHES_MODE', 'shadow')
    expect(touchesMode()).toBe('shadow')
    vi.stubEnv('TOUCHES_MODE', 'banana')
    expect(touchesMode()).toBe('off')
  })
})

describe('runTouchesJob: dry runs and switches', () => {
  it('a dry run plans with the rules only and sends nothing', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), '[File shared: invoice.pdf]')] })
    const { classify, calls: classifyCalls } = fakeClassify()
    const { sender, calls } = fakeSender()
    const r = await runTouchesJob({ write: false, now: NOW, mode: 'live' }, { store, classify, senders: { live: sender, shadow: sender } })
    expect(r.dryRun).toBe(true)
    expect(r.errors).toEqual([])
    expect(classifyCalls).toEqual([])
    expect(calls).toEqual([])
    expect(state.saves).toBe(0)
    expect(details(r).labels).toBe('rules only')
    expect(details(r).clients[0].planned).toEqual([
      { kind: 'first', askId: 'm1', messageId: 'm1', label: 'data', text: FIRST_TOUCH_OFFICE.data },
    ])
  })

  it('a dry run with classify calls the model labeller but still sends nothing', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Please share the November GST challan')] })
    const { classify, calls: classifyCalls } = fakeClassify()
    const { sender, calls } = fakeSender()
    const r = await runTouchesJob({ write: false, now: NOW, mode: 'live', classify: true }, { store, classify, senders: { live: sender } })
    expect(classifyCalls).toEqual([['m1']])
    expect(details(r).clients[0].planned[0].text).toBe(FIRST_TOUCH_OFFICE.query)
    expect(calls).toEqual([])
    expect(state.saves).toBe(0)
  })

  it('mode off sends nothing even in write mode', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), '[File shared: invoice.pdf]')] })
    const { sender, calls } = fakeSender()
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'off' }, { store, senders: { live: sender, shadow: sender } })
    expect(r.dryRun).toBe(true)
    expect(details(r).clients[0].planned).toHaveLength(1)
    expect(calls).toEqual([])
    expect(state.saves).toBe(0)
  })

  it('no enabled clients: nothing read, nothing sent', async () => {
    const { store } = fakeStore({ enabled: null, messages: [msg('m1', 'c1', ago(6), '[File shared: a.pdf]')] })
    const { sender, calls } = fakeSender()
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, senders: { live: sender } })
    expect(r.processed).toBe(0)
    expect(r.errors).toEqual([])
    expect(details(r).notes[0]).toMatch(/touches_enabled/)
    expect(calls).toEqual([])
  })
})

describe('runTouchesJob: sending', () => {
  it('shadow mode uses the Teams sender and records shadow', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'GST return kab file hoga?')] })
    const live = fakeSender()
    const shadow = fakeSender({ status: 'shadow' })
    const r = await runTouchesJob(
      { write: true, now: NOW, mode: 'shadow' },
      { store, classify: fakeClassify({ m1: 'compliance' }).classify, senders: { live: live.sender, shadow: shadow.sender } },
    )
    expect(r.dryRun).toBe(false)
    expect(r.errors).toEqual([])
    expect(r.written).toBe(1)
    expect(live.calls).toEqual([])
    expect(shadow.calls).toHaveLength(1)
    expect(shadow.calls[0]).toMatchObject({ clientId: 'c1', clientName: 'Client c1', vaId: 'va1', text: FIRST_TOUCH_OFFICE.compliance })
    expect(shadow.calls[0].clientText).toBe('GST return kab file hoga?')
    expect(state.current().asks.m1.first).toMatchObject({ status: 'shadow', mode: 'shadow', messageId: 'm1', label: 'compliance' })
  })

  it('an intern who replies while the model is labelling stops the touch (last-moment re-check)', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L for October')], office: { va1: '919876543210' } })
    const { sender, calls } = fakeSender()
    const classify: NonNullable<TouchesJobDeps['classify']> = async (items) => {
      // The reply lands in client_messages during the model call, after the first read.
      state.messages.push(msg('r1', 'c1', NOW.toISOString(), 'Sharing it by 5 pm today', 'team'))
      return new Map(items.map((i) => [i.id, 'query' as TouchLabel]))
    }
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify, senders: { live: sender } })
    expect(calls).toEqual([])
    expect(state.saves).toBe(0)
    expect(details(r).clients[0].skipped).toContainEqual({ messageId: 'm1', reason: 'team replied just now' })
  })

  it('live mode uses the Periskope sender with the group id and office number, and records sent', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L for October')], office: { va1: '919876543210' } })
    const live = fakeSender()
    const shadow = fakeSender({ status: 'shadow' })
    const r = await runTouchesJob(
      { write: true, now: NOW, mode: 'live' },
      { store, classify: fakeClassify().classify, senders: { live: live.sender, shadow: shadow.sender } },
    )
    expect(r.written).toBe(1)
    expect(shadow.calls).toEqual([])
    expect(live.calls[0]).toMatchObject({ groupId: '120363000000000001', officeNumber: '919876543210', text: FIRST_TOUCH_OFFICE.query })
    expect(state.current().asks.m1.first).toMatchObject({ status: 'sent', mode: 'live', providerId: 'p1' })
  })

  it('PERISKOPE_SEND_PHONE sends every live touch from that one number, even with no office number saved', async () => {
    const { store } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L for October')], office: {} })
    const live = fakeSender()
    const r = await runTouchesJob(
      { write: true, now: NOW, mode: 'live', sendPhone: '+91 98765 01234' },
      { store, classify: fakeClassify().classify, senders: { live: live.sender } },
    )
    expect(r.written).toBe(1)
    expect(live.calls[0]).toMatchObject({ officeNumber: '919876501234' })
  })

  it('an invalid PERISKOPE_SEND_PHONE stops live sending before anything is claimed', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L')], office: { va1: '919876543210' } })
    const live = fakeSender()
    const r = await runTouchesJob(
      { write: true, now: NOW, mode: 'live', sendPhone: '12345' },
      { store, classify: fakeClassify().classify, senders: { live: live.sender } },
    )
    expect(live.calls).toEqual([])
    expect(r.fatal).toBe(true)
    expect(r.errors.join(' ')).toMatch(/PERISKOPE_SEND_PHONE/)
    expect(state.current().asks.m1).toBeUndefined()
  })

  it('saves the claim before sending', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L')], office: { va1: '919876543210' } })
    let atSend: string | undefined
    const live = fakeSender({ onSend: () => (atSend = state.current().asks.m1?.first?.status) })
    await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: live.sender } })
    expect(atSend).toBe('claimed')
    expect(state.current().asks.m1.first?.status).toBe('sent')
  })

  it('a lost compare-and-swap race sends nothing and stops the run', async () => {
    const { store, state } = fakeStore({
      clients: [client('c1'), client('c2')],
      messages: [msg('m1', 'c1', ago(6), 'Need the P&L'), msg('m2', 'c2', ago(7), 'Need the balance sheet')],
      office: { va1: '919876543210' },
    })
    state.loseNext = 1
    const live = fakeSender()
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: live.sender } })
    expect(live.calls).toEqual([])
    expect(r.errors).toEqual([])
    expect(details(r).lostRace).toBe(true)
    expect(details(r).notes.join(' ')).toMatch(/another run/)
  })

  it('a failed send is recorded and never retried', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L')], office: { va1: '919876543210' } })
    const failing = fakeSender({ fail: true })
    const r1 = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: failing.sender } })
    expect(failing.calls).toHaveLength(1)
    expect(r1.written).toBe(0)
    expect(r1.errors[0]).toMatch(/status 502/)
    expect(state.current().asks.m1.first).toMatchObject({ status: 'failed', error: 'periskope: send failed with status 502' })

    const ok = fakeSender()
    const r2 = await runTouchesJob(
      { write: true, now: later(1), mode: 'live' },
      { store, classify: fakeClassify().classify, senders: { live: ok.sender } },
    )
    expect(ok.calls).toEqual([])
    expect(r2.errors).toEqual([])
  })

  it('a second run after a sent first touch sends nothing more', async () => {
    const { store } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L')], office: { va1: '919876543210' } })
    const live = fakeSender()
    const deps = { store, classify: fakeClassify().classify, senders: { live: live.sender } }
    await runTouchesJob({ write: true, now: NOW, mode: 'live' }, deps)
    const r2 = await runTouchesJob({ write: true, now: later(1), mode: 'live' }, deps)
    expect(live.calls).toHaveLength(1)
    expect(r2.written).toBe(0)
    expect(details(r2).clients[0].planned).toEqual([])
  })

  it('sends one holding reply when the client adds more and nobody replies, then stops', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L')], office: { va1: '919876543210' } })
    const live = fakeSender()
    const deps = { store, classify: fakeClassify().classify, senders: { live: live.sender } }
    await runTouchesJob({ write: true, now: NOW, mode: 'live' }, deps)
    // Our own touch comes back through va-bot, then the client adds a question 1 minute after the first touch.
    state.messages.push(msg('t1', 'c1', later(0.5).toISOString(), FIRST_TOUCH_OFFICE.query, 'touch'))
    state.messages.push(msg('m2', 'c1', later(1).toISOString(), 'Also the balance sheet please'))
    await runTouchesJob({ write: true, now: later(3), mode: 'live' }, deps)
    expect(live.calls).toHaveLength(1) // still waiting 5 minutes
    await runTouchesJob({ write: true, now: later(7), mode: 'live' }, deps)
    expect(live.calls).toHaveLength(2)
    expect(live.calls[1].text).toBe(FIRST_TOUCH_OFFICE.query)
    state.messages.push(msg('m3', 'c1', later(8).toISOString(), 'And the GST summary'))
    await runTouchesJob({ write: true, now: later(15), mode: 'live' }, deps)
    expect(live.calls).toHaveLength(2)
    expect(state.current().asks.m1.holding).toMatchObject({ status: 'sent', messageId: 'm2' })
  })

  it('a photo and then a question: one reply, to the question, once it has waited (Navekadashi, 29 Dec)', async () => {
    const photo = '[File shared: certificate.jpg]'
    const { store } = fakeStore({
      messages: [msg('m1', 'c1', ago(6), photo), msg('m2', 'c1', ago(3), 'What is meant by this in the GST certificate?')],
      office: { va1: '919876543210' },
    })
    const live = fakeSender()
    const classify = async (items: { id: string }[]) =>
      new Map(items.map((it) => [it.id, it.id === 'm1' ? ('data' as const) : ('question' as const)]))
    const deps = { store, classify, senders: { live: live.sender } }
    await runTouchesJob({ write: true, now: NOW, mode: 'live' }, deps)
    expect(live.calls).toEqual([])
    await runTouchesJob({ write: true, now: later(2.5), mode: 'live' }, deps)
    expect(live.calls.map((c) => c.text)).toEqual([FIRST_TOUCH_OFFICE.question])
    await runTouchesJob({ write: true, now: later(4), mode: 'live' }, deps)
    expect(live.calls).toHaveLength(1)
  })

  it('a question that arrives while the run is labelling stops the "Thank you"', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), '[File shared: certificate.jpg]')], office: { va1: '919876543210' } })
    const live = fakeSender()
    const classify = async () => {
      state.messages.push(msg('m2', 'c1', later(0.1).toISOString(), 'What is meant by this?'))
      return new Map([['m1', 'data' as const]])
    }
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify, senders: { live: live.sender } })
    expect(live.calls).toEqual([])
    expect(details(r).clients[0].skipped).toContainEqual({ messageId: 'm1', reason: 'client wrote more just now' })
  })

  it('a human team reply ends the ask: no touch', async () => {
    const { store } = fakeStore({
      messages: [msg('m1', 'c1', ago(10), 'Need the P&L'), msg('r1', 'c1', ago(7), 'Sharing by evening', 'team')],
      office: { va1: '919876543210' },
    })
    const live = fakeSender()
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: live.sender } })
    expect(live.calls).toEqual([])
    expect(details(r).clients[0].skipped).toContainEqual({ messageId: 'm1', reason: 'team replied' })
  })

  it(`sends at most ${MAX_SENDS_PER_RUN} per run, oldest waiting first`, async () => {
    const ids = Array.from({ length: MAX_SENDS_PER_RUN + 2 }, (_, i) => `c${i + 1}`)
    const { store } = fakeStore({
      clients: ids.map((id) => client(id)),
      messages: ids.map((id, i) => msg(`m-${id}`, id, ago(14.5 - i * 0.5), 'Need the P&L')),
      office: { va1: '919876543210' },
    })
    const live = fakeSender()
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: live.sender } })
    expect(live.calls).toHaveLength(MAX_SENDS_PER_RUN)
    expect(live.calls.map((c) => c.clientId)).toEqual(ids.slice(0, MAX_SENDS_PER_RUN))
    const limited = details(r).clients.flatMap((c) => c.skipped).filter((s) => s.reason === 'run limit')
    expect(limited).toHaveLength(2)
  })

  it('starts no new claim once the run budget is used up', async () => {
    const { store } = fakeStore({
      clients: [client('c1'), client('c2')],
      messages: [msg('m1', 'c1', ago(8), 'Need the P&L'), msg('m2', 'c2', ago(7), 'Need the balance sheet')],
      office: { va1: '919876543210' },
    })
    let ms = 0
    const live = fakeSender({ onSend: () => (ms += CLAIM_BUDGET_MS + 1) })
    const r = await runTouchesJob(
      { write: true, now: NOW, mode: 'live' },
      { store, classify: fakeClassify().classify, senders: { live: live.sender }, clock: () => ms },
    )
    expect(live.calls.map((c) => c.clientId)).toEqual(['c1'])
    expect(details(r).clients[1].skipped).toContainEqual({ messageId: 'm2', reason: 'run time limit' })
  })

  it('live without an office number skips the touch without claiming it', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L')] })
    const live = fakeSender()
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: live.sender } })
    expect(live.calls).toEqual([])
    expect(state.saves).toBe(0)
    expect(details(r).clients[0].skipped).toContainEqual({ messageId: 'm1', reason: 'no office number for the accountant' })
  })

  it('a sender that is not ready (missing key) fails the run before any claim', async () => {
    const { store, state } = fakeStore({ messages: [msg('m1', 'c1', ago(6), 'Need the P&L')], office: { va1: '919876543210' } })
    const live = fakeSender({ problem: 'PERISKOPE_API_KEY is not set' })
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: live.sender } })
    expect(r.fatal).toBe(true)
    expect(r.errors[0]).toMatch(/PERISKOPE_API_KEY/)
    expect(live.calls).toEqual([])
    expect(state.saves).toBe(0)
  })

  it('an unreadable ledger stops all sending (a lost entry could mean a duplicate)', async () => {
    const { store, state } = fakeStore({
      messages: [msg('m1', 'c1', ago(6), 'Need the P&L')],
      office: { va1: '919876543210' },
      ledger: '{"version":1,"asks":{"x":{"bad":true}}}',
    })
    const live = fakeSender()
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: live.sender } })
    expect(r.fatal).toBe(true)
    expect(live.calls).toEqual([])
    expect(state.saves).toBe(0)
  })

  it('details never carry client message text', async () => {
    const secret = 'my password is Hunter2 and phone 9876543210'
    const { store } = fakeStore({ messages: [msg('m1', 'c1', ago(6), secret)], office: { va1: '919876543210' } })
    const live = fakeSender()
    const r = await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: live.sender } })
    const json = JSON.stringify(r)
    expect(json).not.toContain('Hunter2')
    expect(json).not.toContain('9876543210')
  })
})

describe('messagesToLabel and classifyItems', () => {
  it('labels only the open ask, inside the wait and age window, from enabledAt', () => {
    const messages = [
      msg('old', 'c1', ago(200), 'old question'),
      msg('r', 'c1', ago(150), 'answered', 'team'),
      msg('pre', 'c1', ago(130), 'too old for a touch'),
      msg('late', 'c1', ago(20), 'past the labelling window'),
      msg('ok', 'c1', ago(12), 'in the window'),
      msg('young', 'c1', ago(2), 'still waiting'),
    ]
    // 'young' is labelled too, because a file in 'ok' must not be thanked while a question waits behind it.
    expect(messagesToLabel(messages, emptyLedger(), NOW, ENABLED_AT).map((m) => m.id)).toEqual(['ok', 'young'])
    // Nothing has waited 5 minutes yet: no model call.
    expect(messagesToLabel(messages, emptyLedger(), NOW, ago(10))).toEqual([])
    expect(messagesToLabel([...messages, msg('r2', 'c1', ago(1), 'done', 'team')], emptyLedger(), NOW, ENABLED_AT)).toEqual([])
  })

  it('after a sent first touch, labels only what came after it; nothing after a holding reply or a failed first', () => {
    const messages = [msg('m1', 'c1', ago(14), 'q1'), msg('m2', 'c1', ago(8), 'q2')]
    const touch = { at: ago(9), messageId: 'm1', label: 'query' as const, text: 'x', mode: 'live' as const, status: 'sent' as const }
    const ledger: Ledger = { version: 1, asks: { m1: { clientId: 'c1', askId: 'm1', first: touch } } }
    expect(messagesToLabel(messages, ledger, NOW, ENABLED_AT).map((m) => m.id)).toEqual(['m2'])
    const failed: Ledger = { version: 1, asks: { m1: { clientId: 'c1', askId: 'm1', first: { ...touch, status: 'failed' } } } }
    expect(messagesToLabel(messages, failed, NOW, ENABLED_AT)).toEqual([])
    const done: Ledger = { version: 1, asks: { m1: { clientId: 'c1', askId: 'm1', first: touch, holding: { ...touch, messageId: 'm2' } } } }
    expect(messagesToLabel(messages, done, NOW, ENABLED_AT)).toEqual([])
  })

  it('gives each item up to the five messages before it as context', () => {
    const sorted = [
      msg('a', 'c1', ago(60), 'A'),
      msg('b', 'c1', ago(50), 'B', 'team'),
      msg('c', 'c1', ago(40), 'C'),
      msg('d', 'c1', ago(30), 'D'),
      msg('e', 'c1', ago(20), 'E', 'team'),
      msg('f', 'c1', ago(10), 'F'),
      msg('g', 'c1', ago(9), 'G'),
    ]
    expect(classifyItems(sorted, [sorted[0], sorted[2], sorted[6]])).toEqual([
      { id: 'a', body: 'A', messageType: 'chat', before: [] },
      { id: 'c', body: 'C', messageType: 'chat', before: ['Client: A', 'Our team: B'] },
      { id: 'g', body: 'G', messageType: 'chat', before: ['Our team: B', 'Client: C', 'Client: D', 'Our team: E', 'Client: F'] },
    ])
  })

  it('leaves our automatic touches and messages over 2 hours older out of the context', () => {
    const sorted = [
      msg('old', 'c1', ago(200), 'Please confirm the bank balance', 'team'),
      msg('a', 'c1', ago(60), 'Shall we connect @ 11:15', 'team'),
      msg('t', 'c1', ago(50), 'Will check and revert back shortly.', 'touch'),
      msg('b', 'c1', ago(40), 'Yes'),
      msg('c', 'c1', ago(10), 'Please add me'),
    ]
    expect(classifyItems(sorted, [sorted[4]])[0].before).toEqual(['Our team: Shall we connect @ 11:15', 'Client: Yes'])
  })
})

describe('supabaseTouchesStore', () => {
  const C1 = '11111111-1111-4111-8111-111111111111'
  const asDb = (client: unknown) => client as SupabaseClient<Database>
  const team = async () => new Set(['9000000001'])

  it('toTouchMessage: our touch, a team reply (by number or stored direction) and a client message', () => {
    const base = { message_id: 'x', client_id: 'c1', message_timestamp: ago(5), created_at: ago(4), message_type: 'chat' }
    const set = new Set(['9000000001'])
    expect(toTouchMessage({ ...base, body: FIRST_TOUCH_OFFICE.query, sender_phone: '919000000001', direction: 'outgoing' }, set)?.from).toBe('touch')
    expect(toTouchMessage({ ...base, body: 'Done', sender_phone: '+91 90000 00001', direction: 'incoming' }, set)?.from).toBe('team')
    expect(toTouchMessage({ ...base, body: 'Done', sender_phone: null, direction: 'outgoing' }, set)?.from).toBe('team')
    expect(toTouchMessage({ ...base, body: 'Need help', sender_phone: '919999999999', direction: 'incoming' }, set)).toMatchObject({
      from: 'client',
      at: base.message_timestamp,
    })
    expect(toTouchMessage({ ...base, client_id: null, body: 'x', sender_phone: null, direction: null }, set)).toBeNull()
    expect(toTouchMessage({ ...base, message_timestamp: null, body: 'x', sender_phone: null, direction: null }, set)?.at).toBe(base.created_at)
  })

  it('officeNumberFor: digits with 91 for the matching senior, null otherwise', () => {
    const value = JSON.stringify({
      office_numbers: [
        { number: 'bad', senior_va_id: 'va1' },
        { number: '+91 98765 43210', senior_va_id: 'va1' },
        { number: '9123456780', senior_va_id: 'va2' },
      ],
    })
    expect(officeNumberFor(value, 'va1')).toBe('919876543210')
    expect(officeNumberFor(value, 'va2')).toBe('919123456780')
    expect(officeNumberFor(value, 'va3')).toBeNull()
    expect(officeNumberFor(value, null)).toBeNull()
    expect(officeNumberFor('not json', 'va1')).toBeNull()
    expect(officeNumberFor(null, 'va1')).toBeNull()
  })

  it('ledgerReadable: empty is fine, bad JSON or a dropped entry is not', () => {
    expect(ledgerReadable(null, emptyLedger())).toBe(true)
    expect(ledgerReadable('', emptyLedger())).toBe(true)
    expect(ledgerReadable('{bad', parseLedger('{bad'))).toBe(false)
    const bad = '{"version":1,"asks":{"x":{"bad":true}}}'
    expect(ledgerReadable(bad, parseLedger(bad))).toBe(false)
    const good = serialiseLedger(emptyLedger())
    expect(ledgerReadable(good, parseLedger(good))).toBe(true)
  })

  it('reads enabled clients, their messages oldest first and maps directions', async () => {
    const { client } = createFakeSupabase({
      settings: [{ key: 'touches_enabled', value: JSON.stringify({ clientIds: [C1], enabledAt: ENABLED_AT }), note: null }],
      clients: [{ client_id: C1, client_name: 'Ayur', va_id: 'va1', whatsapp_group_id: 'g1' }],
      client_messages: [
        { message_id: 'b', client_id: C1, message_timestamp: ago(10), created_at: ago(10), body: 'Done', message_type: 'chat', sender_phone: '9000000001', direction: 'incoming' },
        { message_id: 'a', client_id: C1, message_timestamp: ago(20), created_at: ago(20), body: 'Need P&L', message_type: 'chat', sender_phone: '9111111111', direction: 'incoming' },
        { message_id: 'z', client_id: C1, message_timestamp: ago(300), created_at: ago(300), body: 'old', message_type: 'chat', sender_phone: null, direction: null },
        { message_id: 'o', client_id: 'other', message_timestamp: ago(5), created_at: ago(5), body: 'x', message_type: 'chat', sender_phone: null, direction: null },
      ],
    })
    const s = supabaseTouchesStore(asDb(client), { teamNumbers: team })
    expect(await s.enabled()).toEqual({ clientIds: [C1], enabledAt: ENABLED_AT })
    expect(await s.clients([C1])).toEqual([{ clientId: C1, clientName: 'Ayur', vaId: 'va1', whatsappGroupId: 'g1' }])
    const messages = await s.messages([C1], ago(180))
    expect(messages.map((m) => [m.id, m.from])).toEqual([
      ['a', 'client'],
      ['b', 'team'],
    ])
  })

  it('saveLedger inserts the first time, then compare-and-swaps on the note', async () => {
    const { client, tables } = createFakeSupabase({ settings: [] }, { unique: { settings: [['key']] } })
    const s = supabaseTouchesStore(asDb(client), { teamNumbers: team })
    const first = await s.ledger()
    expect(first).toMatchObject({ exists: false, rev: null, readable: true })
    const saved = await s.saveLedger(emptyLedger(), first)
    expect(saved?.rev).toBeTruthy()

    // A second writer that read before our insert loses (unique key).
    expect(await s.saveLedger(emptyLedger(), first)).toBeNull()

    const read = await s.ledger()
    expect(read.rev).toBe(saved?.rev)
    const next: Ledger = {
      version: 1,
      asks: { m1: { clientId: 'c1', askId: 'm1', first: { at: ago(1), messageId: 'm1', label: 'query', text: 't', mode: 'live', status: 'claimed' } } },
    }
    const saved2 = await s.saveLedger(next, read)
    expect(saved2).not.toBeNull()
    expect(parseLedger(tables.settings[0].value as string).asks.m1.first?.status).toBe('claimed')

    // The stale read (rev before saved2) now loses and changes nothing.
    expect(await s.saveLedger(emptyLedger(), read)).toBeNull()
    expect(parseLedger(tables.settings[0].value as string).asks.m1).toBeDefined()
  })

  it('saveLedger on a hand-made row with no note matches note is null', async () => {
    const { client } = createFakeSupabase({ settings: [{ key: 'touches_sent', value: serialiseLedger(emptyLedger()), note: null }] })
    const s = supabaseTouchesStore(asDb(client), { teamNumbers: team })
    const read = await s.ledger()
    expect(read).toMatchObject({ exists: true, rev: null, readable: true })
    expect(await s.saveLedger(emptyLedger(), read)).not.toBeNull()
    expect(await s.saveLedger(emptyLedger(), read)).toBeNull()
  })

  it('officeNumber reads settings team_members', async () => {
    const { client } = createFakeSupabase({
      settings: [{ key: 'team_members', value: JSON.stringify({ office_numbers: [{ number: '9876543210', senior_va_id: 'va1' }] }), note: null }],
    })
    const s = supabaseTouchesStore(asDb(client), { teamNumbers: team })
    expect(await s.officeNumber('va1')).toBe('919876543210')
    expect(await s.officeNumber('va2')).toBeNull()
    expect(await s.officeNumber(null)).toBeNull()
  })
})

describe('review fixes', () => {
  it('labels a message only in the first minutes after the wait, never again later', () => {
    const fresh = msg('m1', 'c1', ago(8), 'Need the P&L')
    const late = msg('m2', 'c1', ago(40), 'Need the balance sheet')
    expect(messagesToLabel([fresh], emptyLedger(), NOW, ENABLED_AT).map((m) => m.id)).toEqual(['m1'])
    expect(messagesToLabel([late], emptyLedger(), NOW, ENABLED_AT)).toEqual([])
  })

  it('live mode ignores trial (shadow) touches: a real first touch goes out, not a holding reply', async () => {
    const trial: Ledger = {
      version: 1,
      asks: { m1: { clientId: 'c1', askId: 'm1', first: { at: ago(4), messageId: 'm1', label: 'query', text: FIRST_TOUCH_OFFICE.query, mode: 'shadow', status: 'shadow' } } },
    }
    expect(withoutShadow(trial).asks).toEqual({})
    const { store, state } = fakeStore({
      messages: [msg('m1', 'c1', ago(9), 'Need the P&L'), msg('m2', 'c1', ago(6), 'For October please')],
      ledger: trial,
      office: { va1: '919876543210' },
    })
    const { sender, calls } = fakeSender()
    await runTouchesJob({ write: true, now: NOW, mode: 'live' }, { store, classify: fakeClassify().classify, senders: { live: sender } })
    expect(calls).toHaveLength(1)
    expect(calls[0].text).toBe(FIRST_TOUCH_OFFICE.query)
    expect(state.current().asks.m1.first).toMatchObject({ mode: 'live', status: 'sent' })
  })
})
