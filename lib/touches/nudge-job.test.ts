import { describe, expect, it } from 'vitest'
import { escalationText, nudgesMode, runNudgesJob, type NudgesJobDeps } from './nudge-job'
import { parseNudgeLedger, serialiseNudgeLedger } from './nudge-ledger'
import { emptyNudgeLedger, type NudgeItem, type NudgeLedger } from './nudge-plan'
import type { NudgeStore, StoredNudgeLedger } from './nudge-store'
import { isAutoTouchText } from './templates'
import type { TouchSend, TouchSender } from './sender'
import type { TouchClient, TouchesStore } from './store'
import type { TouchMessage } from './types'

const A = '11111111-1111-4111-8111-111111111111'
const ist = (ymd: string, hm: string) => new Date(`${ymd}T${hm}:00+05:30`)
const isoIst = (ymd: string, hm: string) => ist(ymd, hm).toISOString()
const NOW = ist('2026-12-03', '11:30') // Thursday, office hours
const FROM = isoIst('2026-12-01', '00:00')

const client: TouchClient = { clientId: A, clientName: 'Nalin', vaId: 'va1', whatsappGroupId: '120363000000000001' }
const item = (id: string, askedAt: string, text = 'Bank statement November 2026'): NudgeItem => ({ followUpId: id, clientId: A, item: text, askedAt })
const msg = (id: string, at: string, from: TouchMessage['from'], body = 'ok'): TouchMessage => ({ id, clientId: A, at, body, messageType: 'chat', from })

function fakes(init: { items: NudgeItem[]; messages?: TouchMessage[]; ledger?: NudgeLedger | string; nudgesFrom?: string | null; truncate?: boolean }) {
  const state = { messages: init.messages ?? [], saves: 0, row: null as { value: string; rev: string } | null }
  if (init.ledger !== undefined) state.row = { value: typeof init.ledger === 'string' ? init.ledger : serialiseNudgeLedger(init.ledger), rev: 'r0' }
  let n = 0
  const touches: TouchesStore = {
    enabled: async () => ({ clientIds: [A], enabledAt: FROM, ...(init.nudgesFrom === null ? {} : { nudgesFrom: init.nudgesFrom ?? FROM }) }),
    clients: async () => [client],
    messages: async (ids, since, o) => {
      if (init.truncate) o?.warn?.('too many')
      return state.messages.filter((m) => ids.includes(m.clientId) && m.at >= since)
    },
    ledger: async () => {
      throw new Error('not used')
    },
    saveLedger: async () => {
      throw new Error('not used')
    },
    officeNumber: async () => '919800000000',
  }
  const store: NudgeStore = {
    items: async () => init.items,
    ledger: async (): Promise<StoredNudgeLedger> => {
      if (!state.row) return { ledger: emptyNudgeLedger(), rev: null, exists: false, readable: true }
      const { ledger, readable } = parseNudgeLedger(state.row.value)
      return { ledger, rev: state.row.rev, exists: true, readable }
    },
    saveLedger: async (next, prev) => {
      if ((state.row?.rev ?? null) !== prev.rev || Boolean(state.row) !== prev.exists) return null
      state.row = { value: serialiseNudgeLedger(next), rev: `r${++n}` }
      state.saves++
      return { ledger: next, rev: state.row.rev, exists: true, readable: true }
    },
  }
  const current = () => parseNudgeLedger(state.row?.value ?? null).ledger
  return { touches, store, state, current }
}

function recorder(status: 'sent' | 'shadow' = 'shadow'): TouchSender & { calls: TouchSend[] } {
  const calls: TouchSend[] = []
  return { calls, check: () => null, send: async (t) => (calls.push(t), { status }) }
}

const phraser: NudgesJobDeps['phraser'] = async (items) => items.map((x) => ({ key: x.key, phrase: 'the November 2026 bank statement' }))

describe('nudgesMode', () => {
  it('is off unless shadow or live', () => {
    expect(nudgesMode(undefined)).toBe('off')
    expect(nudgesMode(' Shadow ')).toBe('shadow')
    expect(nudgesMode('live')).toBe('live')
    expect(nudgesMode('yes')).toBe('off')
  })
})

describe('runNudgesJob', () => {
  it('does nothing while touches_enabled has no nudgesFrom', async () => {
    const f = fakes({ items: [item('f1', isoIst('2026-12-03', '10:00'))], nudgesFrom: null })
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, { touches: f.touches, store: f.store })
    expect(r.details).toMatchObject({ notes: ['touches_enabled has no nudgesFrom: nudges are off'] })
    expect(f.state.saves).toBe(0)
  })

  it('a dry run plans in the items own wording and writes nothing', async () => {
    const f = fakes({ items: [item('f1', isoIst('2026-12-03', '10:00'))] })
    const shadow = recorder()
    const r = await runNudgesJob({ write: false, now: NOW, mode: 'shadow' }, { touches: f.touches, store: f.store, senders: { shadow }, phraser })
    expect(r.dryRun).toBe(true)
    expect(JSON.stringify(r.details)).toContain('a gentle reminder from our side on the bank statement November 2026.')
    expect(shadow.calls).toHaveLength(0)
    expect(f.state.saves).toBe(0)
  })

  it('shadow: claims, posts the Teams note, records, and never sends twice', async () => {
    const f = fakes({ items: [item('f1', isoIst('2026-12-03', '10:00'))] })
    const shadow = recorder()
    const deps = { touches: f.touches, store: f.store, senders: { shadow }, phraser }
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, deps)
    expect(r.errors).toEqual([])
    expect(r.written).toBe(1)
    expect(shadow.calls).toHaveLength(1)
    const sent = shadow.calls[0]
    expect(sent.text).toBe('Hi, a gentle reminder from our side on the November 2026 bank statement. Please share when you get a chance. Thank you.')
    expect(isAutoTouchText(sent.text)).toBe(true)
    expect(sent.shadowText).toMatch(/^Trial \(not sent to the client\)\. Shadow would send Nalin reminder 1 of 2:/)
    expect(f.current().items.f1.nudges).toMatchObject([{ n: 1, mode: 'shadow', status: 'shadow' }])

    const again = await runNudgesJob({ write: true, now: new Date(NOW.getTime() + 5 * 60_000), mode: 'shadow' }, deps)
    expect(again.written).toBe(0)
    expect(shadow.calls).toHaveLength(1)
  })

  it('a client message since the plan stops the nudge', async () => {
    const f = fakes({ items: [item('f1', isoIst('2026-12-03', '10:00'))] })
    const shadow = recorder()
    const slowPhraser: NudgesJobDeps['phraser'] = async (items) => {
      f.state.messages.push(msg('m1', isoIst('2026-12-03', '11:29'), 'client'))
      return phraser!(items)
    }
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, { touches: f.touches, store: f.store, senders: { shadow }, phraser: slowPhraser })
    expect(shadow.calls).toHaveLength(0)
    expect(f.state.saves).toBe(0)
    expect(JSON.stringify(r.details)).toContain('client replied just now')
  })

  it('after 2 nudges with no response, alerts the team once', async () => {
    const two: NudgeLedger = {
      version: 1,
      items: {
        f1: {
          clientId: A,
          nudges: [
            { at: isoIst('2026-12-01', '11:00'), n: 1, mode: 'shadow', status: 'shadow', text: 'x' },
            { at: isoIst('2026-12-02', '11:00'), n: 2, mode: 'shadow', status: 'shadow', text: 'x' },
          ],
        },
      },
    }
    const f = fakes({ items: [item('f1', isoIst('2026-12-01', '10:00'))], ledger: two })
    const shadow = recorder()
    const deps = { touches: f.touches, store: f.store, senders: { shadow }, phraser }
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, deps)
    expect(r.errors).toEqual([])
    expect(shadow.calls).toHaveLength(1)
    expect(shadow.calls[0].shadowText).toBe(escalationText('Nalin', 'the November 2026 bank statement', 'shadow'))
    expect(f.current().items.f1.escalation).toMatchObject({ n: 0, status: 'sent' })

    await runNudgesJob({ write: true, now: new Date(NOW.getTime() + 5 * 60_000), mode: 'shadow' }, deps)
    expect(shadow.calls).toHaveLength(1)
  })

  it('live: sends from PERISKOPE_SEND_PHONE and ignores the trial history', async () => {
    const trial: NudgeLedger = {
      version: 1,
      items: { f1: { clientId: A, nudges: [{ at: isoIst('2026-12-02', '11:00'), n: 1, mode: 'shadow', status: 'shadow', text: 'x' }] } },
    }
    const f = fakes({ items: [item('f1', isoIst('2026-12-02', '10:00'))], ledger: trial })
    const live = recorder('sent')
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'live', sendPhone: '98000 11111' }, { touches: f.touches, store: f.store, senders: { live }, phraser })
    expect(r.errors).toEqual([])
    expect(live.calls).toHaveLength(1)
    expect(live.calls[0].officeNumber).toBe('919800011111')
    expect(live.calls[0].text).toMatch(/^Hi, a gentle reminder/)
    expect(f.current().items.f1.nudges).toMatchObject([{ n: 1, mode: 'live', status: 'sent' }])
  })

  it('sends nothing when the ledger cannot be read whole or messages were cut off', async () => {
    const bad = fakes({ items: [item('f1', isoIst('2026-12-03', '10:00'))], ledger: 'not json' })
    const shadow = recorder()
    const r = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, { touches: bad.touches, store: bad.store, senders: { shadow }, phraser })
    expect(r.fatal).toBe(true)
    expect(shadow.calls).toHaveLength(0)

    const cut = fakes({ items: [item('f1', isoIst('2026-12-03', '10:00'))], truncate: true })
    const r2 = await runNudgesJob({ write: true, now: NOW, mode: 'shadow' }, { touches: cut.touches, store: cut.store, senders: { shadow }, phraser })
    expect(r2.details).toMatchObject({ planned: 0 })
    expect(shadow.calls).toHaveLength(0)
  })
})
