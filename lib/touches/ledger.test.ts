import { describe, expect, it } from 'vitest'
import { claimTouch, emptyLedger, parseEnabled, parseLedger, pruneLedger, recordResult, serialiseLedger } from './ledger'
import { LEDGER_KEEP_MS, type Ledger, type PlannedTouch } from './types'

const CLIENT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const NOW = new Date('2026-12-03T05:30:00.000Z')

const firstPlan: PlannedTouch = {
  kind: 'first',
  clientId: CLIENT,
  askId: 'm1',
  messageId: 'm1',
  label: 'query',
  text: 'Hi, thank you.',
}
const holdingPlan: PlannedTouch = { ...firstPlan, kind: 'holding', messageId: 'm2', label: 'data', text: 'Noted.' }

describe('parseLedger', () => {
  it('returns an empty ledger for missing, bad JSON or a bad shape', () => {
    for (const v of [null, undefined, '', '  ', '{oops', '[]', '"x"', '{"version":2,"asks":{}}', '{"version":1,"asks":[]}']) {
      expect(parseLedger(v)).toEqual({ version: 1, asks: {} })
    }
  })

  it('round trips a serialised ledger', () => {
    let l = claimTouch(emptyLedger(), firstPlan, NOW, 'live')
    l = recordResult(l, 'm1', 'first', { status: 'sent', providerId: 'p1' })
    expect(parseLedger(serialiseLedger(l))).toEqual(l)
  })

  it('drops malformed entries and keeps good ones', () => {
    const good = claimTouch(emptyLedger(), firstPlan, NOW, 'shadow')
    const raw = {
      version: 1,
      asks: {
        ...good.asks,
        bad1: { clientId: CLIENT, askId: 'other-key' },
        bad2: { clientId: CLIENT, askId: 'bad2', first: { ...good.asks.m1.first, status: 'done' } },
        bad3: { clientId: CLIENT, askId: 'bad3', first: { ...good.asks.m1.first, at: 'yesterday' } },
        bad4: 'x',
      },
    }
    expect(parseLedger(JSON.stringify(raw))).toEqual(good)
  })
})

describe('parseEnabled', () => {
  it('parses a good value and removes duplicate ids', () => {
    const v = JSON.stringify({ clientIds: [CLIENT, OTHER, CLIENT], enabledAt: '2026-12-03T00:00:00.000Z' })
    expect(parseEnabled(v)).toEqual({ clientIds: [CLIENT, OTHER], enabledAt: '2026-12-03T00:00:00.000Z' })
  })

  it('allows an empty client list', () => {
    expect(parseEnabled('{"clientIds":[],"enabledAt":"2026-12-03T00:00:00Z"}')).toEqual({
      clientIds: [],
      enabledAt: '2026-12-03T00:00:00Z',
    })
  })

  it('returns null for anything bad (fail closed)', () => {
    const bad = [
      null,
      undefined,
      '',
      '{nope',
      '[]',
      JSON.stringify({ clientIds: ['not-a-uuid'], enabledAt: '2026-12-03T00:00:00Z' }),
      JSON.stringify({ clientIds: [CLIENT, 5], enabledAt: '2026-12-03T00:00:00Z' }),
      JSON.stringify({ clientIds: CLIENT, enabledAt: '2026-12-03T00:00:00Z' }),
      JSON.stringify({ clientIds: [CLIENT] }),
      JSON.stringify({ clientIds: [CLIENT], enabledAt: 'today' }),
      JSON.stringify({ clientIds: [CLIENT], enabledAt: '2026-13-45T00:00:00Z' }),
      JSON.stringify({ clientIds: [CLIENT], enabledAt: 1764720000000 }),
    ]
    for (const v of bad) expect(parseEnabled(v)).toBeNull()
  })
})

describe('claimTouch', () => {
  it('adds a claimed first touch without mutating the input', () => {
    const before = emptyLedger()
    const after = claimTouch(before, firstPlan, NOW, 'live')
    expect(before).toEqual(emptyLedger())
    expect(after.asks.m1).toEqual({
      clientId: CLIENT,
      askId: 'm1',
      first: { at: NOW.toISOString(), messageId: 'm1', label: 'query', text: 'Hi, thank you.', mode: 'live', status: 'claimed' },
    })
  })

  it('adds a holding touch next to the first', () => {
    const l1 = claimTouch(emptyLedger(), firstPlan, NOW, 'shadow')
    const l2 = claimTouch(l1, holdingPlan, new Date(NOW.getTime() + 60_000), 'shadow')
    expect(l1.asks.m1.holding).toBeUndefined()
    expect(l2.asks.m1.first).toEqual(l1.asks.m1.first)
    expect(l2.asks.m1.holding).toMatchObject({ messageId: 'm2', label: 'data', status: 'claimed', mode: 'shadow' })
  })

  it('never overwrites an existing touch, whatever its status', () => {
    const l1 = claimTouch(emptyLedger(), firstPlan, NOW, 'live')
    expect(() => claimTouch(l1, firstPlan, NOW, 'live')).toThrow(/already/)
    const failed = recordResult(l1, 'm1', 'first', { status: 'failed', error: 'timeout' })
    expect(() => claimTouch(failed, firstPlan, NOW, 'live')).toThrow(/already/)
    const l2 = claimTouch(l1, holdingPlan, NOW, 'live')
    expect(() => claimTouch(l2, holdingPlan, NOW, 'live')).toThrow(/already/)
  })

  it('refuses an ask that belongs to another client', () => {
    const l1 = claimTouch(emptyLedger(), firstPlan, NOW, 'live')
    expect(() => claimTouch(l1, { ...holdingPlan, clientId: OTHER }, NOW, 'live')).toThrow(/another client/)
  })
})

describe('recordResult', () => {
  it('records sent with the provider id without mutating the input', () => {
    const l1 = claimTouch(emptyLedger(), firstPlan, NOW, 'live')
    const l2 = recordResult(l1, 'm1', 'first', { status: 'sent', providerId: 'abc' })
    expect(l1.asks.m1.first?.status).toBe('claimed')
    expect(l2.asks.m1.first).toMatchObject({ status: 'sent', providerId: 'abc', at: NOW.toISOString() })
    expect(l2.asks.m1.first).not.toHaveProperty('error')
  })

  it('records shadow and failed', () => {
    const l1 = claimTouch(emptyLedger(), firstPlan, NOW, 'shadow')
    expect(recordResult(l1, 'm1', 'first', { status: 'shadow' }).asks.m1.first?.status).toBe('shadow')
    const failed = recordResult(l1, 'm1', 'first', { status: 'failed', error: 'HTTP 500' })
    expect(failed.asks.m1.first).toMatchObject({ status: 'failed', error: 'HTTP 500' })
  })

  it('throws when nothing was claimed', () => {
    expect(() => recordResult(emptyLedger(), 'm1', 'first', { status: 'sent' })).toThrow(/no first/)
    const l1 = claimTouch(emptyLedger(), firstPlan, NOW, 'live')
    expect(() => recordResult(l1, 'm1', 'holding', { status: 'sent' })).toThrow(/no holding/)
  })
})

describe('pruneLedger', () => {
  it('drops entries whose latest touch is older than LEDGER_KEEP_MS', () => {
    const old = new Date(NOW.getTime() - LEDGER_KEEP_MS - 60_000)
    const recent = new Date(NOW.getTime() - LEDGER_KEEP_MS + 60_000)
    let l: Ledger = claimTouch(emptyLedger(), firstPlan, old, 'live')
    l = claimTouch(l, { ...firstPlan, askId: 'm9', messageId: 'm9' }, old, 'live')
    // m9 has an old first touch but a recent holding reply, so it stays.
    l = claimTouch(l, { ...holdingPlan, askId: 'm9' }, recent, 'live')
    l = claimTouch(l, { ...firstPlan, askId: 'm5', messageId: 'm5' }, NOW, 'live')
    const pruned = pruneLedger(l, NOW)
    expect(Object.keys(pruned.asks).sort()).toEqual(['m5', 'm9'])
    expect(Object.keys(l.asks)).toHaveLength(3)
  })

  it('drops entries with no touch at all', () => {
    const l: Ledger = { version: 1, asks: { x: { clientId: CLIENT, askId: 'x' } } }
    expect(pruneLedger(l, NOW).asks).toEqual({})
  })
})

describe('serialiseLedger', () => {
  it('writes plain JSON with version 1', () => {
    expect(JSON.parse(serialiseLedger(emptyLedger()))).toEqual({ version: 1, asks: {} })
  })
})
