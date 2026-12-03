import { describe, expect, it } from 'vitest'
import {
  claimEscalation,
  claimNudge,
  NUDGE_LEDGER_KEEP_MS,
  nudgesWithoutShadow,
  parseNudgeLedger,
  pruneNudgeLedger,
  recordEscalation,
  recordNudge,
  serialiseNudgeLedger,
} from './nudge-ledger'
import { emptyNudgeLedger } from './nudge-plan'

const A = 'client-a'
const NOW = new Date('2026-12-03T06:00:00.000Z')

describe('nudge ledger', () => {
  it('claims, records and reads back', () => {
    let l = claimNudge(emptyNudgeLedger(), A, [{ followUpId: 'f1', n: 1 }, { followUpId: 'f2', n: 1 }], 'Hi', NOW, 'shadow')
    l = recordNudge(l, [{ followUpId: 'f1', n: 1 }, { followUpId: 'f2', n: 1 }], { status: 'shadow' })
    l = claimEscalation(l, A, 'f1', 'alert', NOW, 'shadow')
    l = recordEscalation(l, 'f1', { status: 'failed', error: 'teams down' })
    const back = parseNudgeLedger(serialiseNudgeLedger(l))
    expect(back.readable).toBe(true)
    expect(back.ledger).toEqual(l)
    expect(back.ledger.items.f1.nudges[0]).toMatchObject({ n: 1, status: 'shadow', text: 'Hi' })
    expect(back.ledger.items.f1.escalation).toMatchObject({ n: 0, status: 'failed', error: 'teams down' })
  })

  it('never claims the same nudge or escalation twice, and never across clients', () => {
    const l = claimNudge(emptyNudgeLedger(), A, [{ followUpId: 'f1', n: 1 }], 'Hi', NOW, 'live')
    expect(() => claimNudge(l, A, [{ followUpId: 'f1', n: 1 }], 'Hi', NOW, 'live')).toThrow()
    expect(() => claimNudge(l, 'client-b', [{ followUpId: 'f1', n: 2 }], 'Hi', NOW, 'live')).toThrow()
    const e = claimEscalation(l, A, 'f1', 'alert', NOW, 'live')
    expect(() => claimEscalation(e, A, 'f1', 'alert', NOW, 'live')).toThrow()
    expect(() => recordNudge(l, [{ followUpId: 'f9', n: 1 }], { status: 'sent' })).toThrow()
    expect(() => recordEscalation(l, 'f1', { status: 'sent' })).toThrow()
  })

  it('reads an empty value as empty and junk as unreadable', () => {
    expect(parseNudgeLedger(null)).toEqual({ ledger: emptyNudgeLedger(), readable: true })
    expect(parseNudgeLedger('not json').readable).toBe(false)
    expect(parseNudgeLedger('{"version":2,"items":{}}').readable).toBe(false)
    const partly = parseNudgeLedger(JSON.stringify({ version: 1, items: { ok: { clientId: A, nudges: [] }, bad: { nudges: 'x' } } }))
    expect(partly.readable).toBe(false)
    expect(Object.keys(partly.ledger.items)).toEqual(['ok'])
  })

  it('prunes old entries and drops shadow history for live', () => {
    const old = new Date(NOW.getTime() - NUDGE_LEDGER_KEEP_MS - 60_000)
    let l = claimNudge(emptyNudgeLedger(), A, [{ followUpId: 'old', n: 1 }], 'Hi', old, 'shadow')
    l = claimNudge(l, A, [{ followUpId: 'new', n: 1 }], 'Hi', NOW, 'shadow')
    l = claimNudge(l, A, [{ followUpId: 'live', n: 1 }], 'Hi', NOW, 'live')
    expect(Object.keys(pruneNudgeLedger(l, NOW).items).sort()).toEqual(['live', 'new'])
    expect(Object.keys(nudgesWithoutShadow(l).items)).toEqual(['live'])
  })
})
