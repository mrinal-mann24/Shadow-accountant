import { describe, expect, it } from 'vitest'
import { claimTouch, emptyLedger, recordResult } from './ledger'
import { buildAsks, confirmTouches, planTouches } from './plan'
import { FIRST_TOUCH_AFTER_HOURS, FIRST_TOUCH_BEFORE_OFFICE, FIRST_TOUCH_OFFICE, HOLDING_AFTER_HOURS, HOLDING_OFFICE } from './templates'
import type { Ledger, SentTouch, TouchLabel, TouchMessage } from './types'

const CLIENT = '11111111-1111-4111-8111-111111111111'
// Thursday 3 Dec 2026, 11:00 IST (office hours).
const OFFICE_BASE = Date.parse('2026-12-03T05:30:00.000Z')
// Thursday 3 Dec 2026, 22:00 IST (after hours).
const NIGHT_BASE = Date.parse('2026-12-03T16:30:00.000Z')
const ENABLED_AT = '2026-12-01T00:00:00.000Z'
const MIN = 60_000

function iso(base: number, minutes: number): string {
  return new Date(base + minutes * MIN).toISOString()
}

function msg(id: string, minute: number, from: TouchMessage['from'] = 'client', base = OFFICE_BASE): TouchMessage {
  return { id, clientId: CLIENT, at: iso(base, minute), body: `body ${id}`, messageType: 'chat', from }
}

function labels(entries: Record<string, TouchLabel>): Map<string, TouchLabel> {
  return new Map(Object.entries(entries))
}

function plan(o: {
  messages: TouchMessage[]
  labels: Record<string, TouchLabel>
  nowMinute: number
  ledger?: Ledger
  base?: number
  enabledAt?: string
}) {
  return planTouches({
    now: new Date((o.base ?? OFFICE_BASE) + o.nowMinute * MIN),
    messages: o.messages,
    labels: labels(o.labels),
    ledger: o.ledger ?? emptyLedger(),
    enabledAt: o.enabledAt ?? ENABLED_AT,
  })
}

function ledgerWith(askId: string, first?: Partial<SentTouch>, holding?: Partial<SentTouch>): Ledger {
  const base: SentTouch = {
    at: iso(OFFICE_BASE, 5),
    messageId: askId,
    label: 'query',
    text: FIRST_TOUCH_OFFICE.query,
    mode: 'live',
    status: 'sent',
  }
  return {
    version: 1,
    asks: {
      [askId]: {
        clientId: CLIENT,
        askId,
        ...(first ? { first: { ...base, ...first } } : {}),
        ...(holding ? { holding: { ...base, ...holding } } : {}),
      },
    },
  }
}

describe('buildAsks', () => {
  it('groups client messages since the last team message and closes asks on a team reply', () => {
    const asks = buildAsks([msg('a', 0), msg('b', 1), msg('t1', 2, 'team'), msg('c', 3)])
    expect(asks).toEqual([
      { askId: 'a', clientMessages: [msg('a', 0), msg('b', 1)], closed: true },
      { askId: 'c', clientMessages: [msg('c', 3)], closed: false },
    ])
  })

  it('does not end an ask on our own touch message', () => {
    const asks = buildAsks([msg('a', 0), msg('x', 5, 'touch'), msg('b', 7)])
    expect(asks).toHaveLength(1)
    expect(asks[0]).toMatchObject({ askId: 'a', closed: false })
    expect(asks[0].clientMessages.map((m) => m.id)).toEqual(['a', 'b'])
  })

  it('sorts unordered input by time then id', () => {
    const asks = buildAsks([msg('c', 3), msg('t1', 2, 'team'), msg('b', 0), msg('a', 0)])
    expect(asks.map((a) => a.askId)).toEqual(['a', 'c'])
    expect(asks[0].clientMessages.map((m) => m.id)).toEqual(['a', 'b'])
  })

  it('ignores team messages with no open ask and returns nothing for no client messages', () => {
    expect(buildAsks([msg('t1', 0, 'team'), msg('x', 1, 'touch')])).toEqual([])
    expect(buildAsks([])).toEqual([])
  })
})

describe('confirmTouches', () => {
  const said = (id: string, minute: number, body: string, outgoing: boolean): TouchMessage => ({ ...msg(id, minute, 'touch'), body, outgoing })

  it('a "Thank you" the team typed is a team reply: no automatic "Thank you" on top', () => {
    const messages = confirmTouches([msg('f1', 0), said('t1', 2, 'Thank you', true)], emptyLedger())
    expect(messages[1].from).toBe('team')
    const r = plan({ messages, labels: { f1: 'data' }, nowMinute: 6 })
    expect(r.planned).toEqual([])
  })

  it('our own "Thank you" (in the ledger, sent just before) stays ours', () => {
    const ledger = ledgerWith('f1', { at: iso(OFFICE_BASE, 5), text: FIRST_TOUCH_OFFICE.data })
    const messages = confirmTouches([msg('f1', 0), said('t1', 5.2, 'Thank you.', true)], ledger)
    expect(messages[1].from).toBe('touch')
  })

  it('a client "Noted" is a client message; long and older wording is left as it is', () => {
    expect(confirmTouches([said('c1', 0, 'Noted', false)], emptyLedger())[0].from).toBe('client')
    const old = said('o1', 0, 'Thank you, we have received this. We will update it in the books and let you know if anything is missing.', true)
    expect(confirmTouches([old], emptyLedger())[0].from).toBe('touch')
  })
})

describe('planTouches: first touch', () => {
  it('plans a first touch after 5 minutes with no team reply (office text per type)', () => {
    const r = plan({ messages: [msg('a', 0)], labels: { a: 'question' }, nowMinute: 5 })
    expect(r.planned).toEqual([
      { kind: 'first', clientId: CLIENT, askId: 'a', messageId: 'a', label: 'question', text: FIRST_TOUCH_OFFICE.question },
    ])
  })

  it('waits while the message is younger than 5 minutes (interns may be typing)', () => {
    const r = plan({ messages: [msg('a', 0)], labels: { a: 'query' }, nowMinute: 4 })
    expect(r.planned).toEqual([])
    expect(r.skipped).toEqual([{ messageId: 'a', reason: 'waiting 5 min' }])
  })

  it('sends nothing when an intern replies within 5 minutes', () => {
    const r = plan({ messages: [msg('a', 0), msg('t1', 3, 'team')], labels: { a: 'query' }, nowMinute: 6 })
    expect(r.planned).toEqual([])
    expect(r.skipped).toEqual([{ messageId: 'a', reason: 'team replied' }])
  })

  it('sends nothing for a client message within 30 minutes after a team message (HealthyChef, 4 Dec)', () => {
    // Our invoice at minute 0, the client's payment receipt a minute later.
    const r = plan({ messages: [msg('t1', 0, 'team'), msg('r', 1)], labels: { r: 'data' }, nowMinute: 7 })
    expect(r.planned).toEqual([])
    expect(r.skipped).toEqual([{ messageId: 'r', reason: 'team active' }])
  })

  it('sends nothing 17 minutes after our team shared a call link (Down The Rabbit Hole, 9 Dec)', () => {
    // 11:02 our "Shall we connect @ 11:15", client acks, 11:19 "Please add me": the team was running the call.
    const r = plan({
      messages: [msg('t1', 0, 'team'), msg('s', 2), msg('y', 17), msg('p', 17)],
      labels: { s: 'ack', y: 'ack', p: 'query' },
      nowMinute: 22,
    })
    expect(r.planned).toEqual([])
    expect(r.skipped).toContainEqual({ messageId: 'p', reason: 'team active' })
  })

  it('still plans a first touch for a client message more than 30 minutes after the team message', () => {
    const r = plan({ messages: [msg('t1', 0, 'team'), msg('a', 31)], labels: { a: 'query' }, nowMinute: 37 })
    expect(r.planned).toHaveLength(1)
    expect(r.planned[0]).toMatchObject({ kind: 'first', messageId: 'a', label: 'query' })
  })

  it('skips the early line but touches a later qualifying line of the same ask', () => {
    const r = plan({ messages: [msg('t1', 0, 'team'), msg('r', 1), msg('q', 35)], labels: { r: 'data', q: 'question' }, nowMinute: 41 })
    expect(r.planned).toHaveLength(1)
    expect(r.planned[0]).toMatchObject({ messageId: 'q', label: 'question' })
  })

  it('plans one touch for several lines in a row, on the first qualifying line', () => {
    const r = plan({
      messages: [msg('a', 0), msg('b', 1), msg('c', 2)],
      labels: { a: 'query', b: 'query', c: 'question' },
      nowMinute: 8,
    })
    expect(r.planned).toHaveLength(1)
    expect(r.planned[0]).toMatchObject({ kind: 'first', askId: 'a', messageId: 'a', label: 'query' })
  })

  it('plans one touch for a file then a second file', () => {
    const r = plan({ messages: [msg('f1', 0), msg('f2', 1)], labels: { f1: 'data', f2: 'data' }, nowMinute: 6 })
    expect(r.planned).toHaveLength(1)
    expect(r.planned[0]).toMatchObject({ messageId: 'f1', label: 'data', text: FIRST_TOUCH_OFFICE.data })
  })

  it('does not plan another first touch once one is in the ledger', () => {
    const ledger = ledgerWith('f1', { messageId: 'f1', label: 'data', at: iso(OFFICE_BASE, 5) })
    const r = plan({ messages: [msg('f1', 0), msg('f2', 1)], labels: { f1: 'data', f2: 'data' }, nowMinute: 10, ledger })
    expect(r.planned).toEqual([])
  })

  it('gives a new first touch to a new question after a team reply (new ask)', () => {
    const ledger = ledgerWith('a', { messageId: 'a' })
    const r = plan({
      messages: [msg('a', 0), msg('x', 5, 'touch'), msg('t1', 20, 'team'), msg('b', 55)],
      labels: { a: 'query', b: 'compliance' },
      nowMinute: 61,
      ledger,
    })
    expect(r.planned).toEqual([
      { kind: 'first', clientId: CLIENT, askId: 'b', messageId: 'b', label: 'compliance', text: FIRST_TOUCH_OFFICE.compliance },
    ])
    expect(r.skipped).toContainEqual({ messageId: 'a', reason: 'team replied' })
  })

  it('uses the after-hours text for every type outside office hours', () => {
    for (const label of ['query', 'question', 'compliance', 'data'] as const) {
      const r = plan({ messages: [msg('a', 0, 'client', NIGHT_BASE)], labels: { a: label }, nowMinute: 5, base: NIGHT_BASE })
      expect(r.planned[0]?.text).toBe(FIRST_TOUCH_AFTER_HOURS)
    }
  })

  it('says "once we are in office" before 09:30 on a weekday, and "next working day" before 09:30 on a Saturday', () => {
    // Wednesday 9 Dec 2026, 08:05 IST (Down The Rabbit Hole got "next working day" here).
    const WED_EARLY = Date.parse('2026-12-09T02:35:00.000Z')
    const wed = plan({ messages: [msg('a', 0, 'client', WED_EARLY)], labels: { a: 'query' }, nowMinute: 5, base: WED_EARLY })
    expect(wed.planned[0]?.text).toBe(FIRST_TOUCH_BEFORE_OFFICE)
    // Saturday 12 Dec 2026, 08:05 IST.
    const SAT_EARLY = Date.parse('2026-12-12T02:35:00.000Z')
    const sat = plan({ messages: [msg('a', 0, 'client', SAT_EARLY)], labels: { a: 'query' }, nowMinute: 5, base: SAT_EARLY })
    expect(sat.planned[0]?.text).toBe(FIRST_TOUCH_AFTER_HOURS)
  })

  it('never touches ok, otp or other', () => {
    const r = plan({
      messages: [msg('a', 0), msg('b', 1), msg('c', 2)],
      labels: { a: 'ack', b: 'otp', c: 'other' },
      nowMinute: 30,
    })
    expect(r.planned).toEqual([])
    expect(r.skipped).toEqual([
      { messageId: 'a', reason: 'not a qualifying type' },
      { messageId: 'b', reason: 'not a qualifying type' },
      { messageId: 'c', reason: 'not a qualifying type' },
    ])
  })

  it('skips an ack and touches the qualifying message after it', () => {
    const r = plan({ messages: [msg('a', 0), msg('b', 1)], labels: { a: 'ack', b: 'question' }, nowMinute: 6 })
    expect(r.planned[0]).toMatchObject({ askId: 'a', messageId: 'b', label: 'question' })
  })

  it('skips unlabelled messages so they can be labelled next run', () => {
    const r = plan({ messages: [msg('a', 0)], labels: {}, nowMinute: 10 })
    expect(r.planned).toEqual([])
    expect(r.skipped).toEqual([{ messageId: 'a', reason: 'unlabelled' }])
  })

  it('skips messages older than 2 hours', () => {
    const r = plan({ messages: [msg('a', 0)], labels: { a: 'query' }, nowMinute: 121 })
    expect(r.planned).toEqual([])
    expect(r.skipped).toEqual([{ messageId: 'a', reason: 'too old' }])
  })

  it('skips messages before enabledAt, and fails closed on a bad enabledAt', () => {
    const late = plan({ messages: [msg('a', 0)], labels: { a: 'query' }, nowMinute: 10, enabledAt: iso(OFFICE_BASE, 1) })
    expect(late.planned).toEqual([])
    expect(late.skipped).toEqual([{ messageId: 'a', reason: 'before enabledAt' }])
    const bad = plan({ messages: [msg('a', 0)], labels: { a: 'query' }, nowMinute: 10, enabledAt: 'not a date' })
    expect(bad.planned).toEqual([])
  })

  it('handles unordered input', () => {
    const r = plan({
      messages: [msg('c', 2), msg('t1', -40, 'team'), msg('b', 1), msg('a', 0), msg('z', -45)],
      labels: { a: 'question', b: 'query', c: 'query', z: 'query' },
      nowMinute: 7,
    })
    expect(r.planned).toHaveLength(1)
    expect(r.planned[0]).toMatchObject({ askId: 'a', messageId: 'a', label: 'question' })
  })

  it('returns nothing for no messages and never puts message text in skip reasons', () => {
    expect(plan({ messages: [], labels: {}, nowMinute: 0 })).toEqual({ planned: [], skipped: [] })
    const r = plan({ messages: [msg('a', 0), msg('b', 1)], labels: { a: 'ack' }, nowMinute: 3 })
    expect(JSON.stringify(r.skipped)).not.toContain('body ')
  })
})

describe('planTouches: a file and a question together (Navekadashi, 29 Dec 2026)', () => {
  // A photo of the GST certificate, then a second later "What is meant by this ...?". The client got "Thank you."
  it('answers the question, not the file', () => {
    const r = plan({ messages: [msg('f', 0), msg('q', 1 / 60)], labels: { f: 'data', q: 'question' }, nowMinute: 5.7 })
    expect(r.planned).toMatchObject([{ kind: 'first', askId: 'f', messageId: 'q', label: 'question', text: FIRST_TOUCH_OFFICE.question }])
    expect(r.skipped).toContainEqual({ messageId: 'f', reason: 'client also asked something' })
  })

  it('looks past other files and small talk to find the ask', () => {
    const r = plan({
      messages: [msg('f', 0), msg('k', 0.1), msg('f2', 0.2), msg('q', 1)],
      labels: { f: 'data', k: 'ack', f2: 'data', q: 'query' },
      nowMinute: 7,
    })
    expect(r.planned).toMatchObject([{ messageId: 'q', label: 'query' }])
  })

  it('waits for the question when it came a few minutes after the file, then sends one reply', () => {
    const o = { messages: [msg('f', 0), msg('q', 4)], labels: { f: 'data', q: 'question' } as Record<string, TouchLabel> }
    expect(plan({ ...o, nowMinute: 6 }).planned).toEqual([])
    expect(plan({ ...o, nowMinute: 9 }).planned).toMatchObject([{ messageId: 'q', text: FIRST_TOUCH_OFFICE.question }])
  })

  it('holds the "Thank you" while a later message could not be labelled', () => {
    const r = plan({ messages: [msg('f', 0), msg('u', 1)], labels: { f: 'data' }, nowMinute: 7 })
    expect(r.planned).toEqual([])
    expect(r.skipped).toContainEqual({ messageId: 'f', reason: 'later message unlabelled' })
  })

  it('holds the "Thank you" when a message just before the file could not be labelled, not for an old one', () => {
    const near = plan({ messages: [msg('u', 0), msg('f', 1)], labels: { f: 'data' }, nowMinute: 7 })
    expect(near.planned).toEqual([])
    expect(near.skipped).toContainEqual({ messageId: 'f', reason: 'earlier message unlabelled' })
    // Labels are not stored, so an old "ok" is unlabelled again: it must not block the file.
    const old = plan({ messages: [msg('u', 0), msg('f', 30)], labels: { f: 'data' }, nowMinute: 36 })
    expect(old.planned).toMatchObject([{ messageId: 'f' }])
  })

  it('still thanks for files on their own, or with only an ok after them', () => {
    const r = plan({ messages: [msg('f', 0), msg('f2', 0.1), msg('k', 1)], labels: { f: 'data', f2: 'data', k: 'ack' }, nowMinute: 6 })
    expect(r.planned).toMatchObject([{ messageId: 'f', text: FIRST_TOUCH_OFFICE.data }])
  })
})

describe('planTouches: holding reply', () => {
  it('plans one holding reply when the client adds a question after a sent first touch', () => {
    const ledger = ledgerWith('a', { messageId: 'a', at: iso(OFFICE_BASE, 5) })
    const r = plan({
      messages: [msg('a', 0), msg('x', 5, 'touch'), msg('b', 8)],
      labels: { a: 'query', b: 'question' },
      nowMinute: 13,
      ledger,
    })
    expect(r.planned).toHaveLength(1)
    expect(r.planned[0]).toMatchObject({ kind: 'holding', askId: 'a', messageId: 'b', label: 'question' })
    // 25 Dec 2026, Ayurpet: "the invoices you have right or do they also need to be updated on drive?" got "Noted."
    expect(r.planned[0].text).toBe(FIRST_TOUCH_OFFICE.question)
  })

  it('says "Noted" only for documents; an ask at night gets the after-hours text', () => {
    const held = (label: TouchLabel, base = OFFICE_BASE) =>
      plan({
        messages: [msg('a', 0, 'client', base), msg('b', 8, 'client', base)],
        labels: { a: 'query', b: label },
        nowMinute: 13,
        ledger: ledgerWith('a', { messageId: 'a', at: iso(base, 5) }),
        base,
      }).planned[0]?.text
    expect(HOLDING_OFFICE).toContain(held('data'))
    expect(held('query')).toBe(FIRST_TOUCH_OFFICE.query)
    expect(held('compliance')).toBe(FIRST_TOUCH_OFFICE.compliance)
    expect(held('question', NIGHT_BASE)).toBe(FIRST_TOUCH_AFTER_HOURS)
  })

  it('answers the question, not the file sent just before it, after a first touch too', () => {
    const r = plan({
      messages: [msg('a', 0), msg('f', 8), msg('q', 9)],
      labels: { a: 'query', f: 'data', q: 'question' },
      nowMinute: 14,
      ledger: ledgerWith('a', { messageId: 'a', at: iso(OFFICE_BASE, 5) }),
    })
    expect(r.planned).toMatchObject([{ kind: 'holding', messageId: 'q', text: FIRST_TOUCH_OFFICE.question }])
  })

  it('also works after a shadow first touch, and uses the after-hours holding texts at night', () => {
    const ledger = ledgerWith('a', { messageId: 'a', at: iso(NIGHT_BASE, 5), status: 'shadow', mode: 'shadow' })
    const r = plan({
      messages: [msg('a', 0, 'client', NIGHT_BASE), msg('b', 8, 'client', NIGHT_BASE)],
      labels: { a: 'query', b: 'data' },
      nowMinute: 13,
      ledger,
      base: NIGHT_BASE,
    })
    expect(r.planned[0]).toMatchObject({ kind: 'holding', messageId: 'b' })
    expect(HOLDING_AFTER_HOURS).toContain(r.planned[0].text)
  })

  it('waits 5 minutes after the follow-up message', () => {
    const ledger = ledgerWith('a', { messageId: 'a', at: iso(OFFICE_BASE, 5) })
    const r = plan({ messages: [msg('a', 0), msg('b', 8)], labels: { a: 'query', b: 'query' }, nowMinute: 12, ledger })
    expect(r.planned).toEqual([])
    expect(r.skipped).toContainEqual({ messageId: 'b', reason: 'waiting 5 min' })
  })

  it('does not count client messages sent before the first touch', () => {
    const ledger = ledgerWith('a', { messageId: 'a', at: iso(OFFICE_BASE, 5) })
    const r = plan({ messages: [msg('a', 0), msg('b', 3)], labels: { a: 'query', b: 'query' }, nowMinute: 20, ledger })
    expect(r.planned).toEqual([])
  })

  it('needs a qualifying follow-up (a thanks gets nothing)', () => {
    const ledger = ledgerWith('a', { messageId: 'a', at: iso(OFFICE_BASE, 5) })
    const r = plan({ messages: [msg('a', 0), msg('b', 8)], labels: { a: 'query', b: 'ack' }, nowMinute: 20, ledger })
    expect(r.planned).toEqual([])
    expect(r.skipped).toContainEqual({ messageId: 'b', reason: 'not a qualifying type' })
  })

  it('is sent only once per ask', () => {
    const ledger = ledgerWith('a', { messageId: 'a', at: iso(OFFICE_BASE, 5) }, { messageId: 'b', at: iso(OFFICE_BASE, 13) })
    const r = plan({
      messages: [msg('a', 0), msg('b', 8), msg('c', 20)],
      labels: { a: 'query', b: 'query', c: 'query' },
      nowMinute: 30,
      ledger,
    })
    expect(r.planned).toEqual([])
    expect(r.skipped).toContainEqual({ messageId: 'b', reason: 'already sent' })
  })

  it('is not planned when the first touch is only claimed or failed', () => {
    for (const status of ['claimed', 'failed'] as const) {
      const ledger = ledgerWith('a', { messageId: 'a', at: iso(OFFICE_BASE, 5), status })
      const r = plan({ messages: [msg('a', 0), msg('b', 8)], labels: { a: 'query', b: 'query' }, nowMinute: 20, ledger })
      expect(r.planned).toEqual([])
      expect(r.skipped).toContainEqual({ messageId: 'a', reason: `first touch ${status}` })
    }
  })

  it('stops once the team replies', () => {
    const ledger = ledgerWith('a', { messageId: 'a', at: iso(OFFICE_BASE, 5) })
    const r = plan({
      messages: [msg('a', 0), msg('b', 8), msg('t1', 10, 'team')],
      labels: { a: 'query', b: 'query' },
      nowMinute: 20,
      ledger,
    })
    expect(r.planned).toEqual([])
    expect(r.skipped).toEqual([{ messageId: 'a', reason: 'team replied' }])
  })

  it('round trips with the ledger helpers: first, then holding, then nothing', () => {
    const messages = [msg('a', 0)]
    const labelMap = { a: 'query', b: 'question' } as Record<string, TouchLabel>
    const r1 = plan({ messages, labels: labelMap, nowMinute: 5 })
    let ledger = claimTouch(emptyLedger(), r1.planned[0], new Date(OFFICE_BASE + 5 * MIN), 'live')
    expect(plan({ messages, labels: labelMap, nowMinute: 6, ledger }).planned).toEqual([])
    ledger = recordResult(ledger, 'a', 'first', { status: 'sent', providerId: 'p1' })
    const later = [...messages, msg('x', 5, 'touch'), msg('b', 9)]
    const r2 = plan({ messages: later, labels: labelMap, nowMinute: 14, ledger })
    expect(r2.planned[0]).toMatchObject({ kind: 'holding', messageId: 'b' })
    ledger = claimTouch(ledger, r2.planned[0], new Date(OFFICE_BASE + 14 * MIN), 'live')
    expect(plan({ messages: [...later, msg('c', 20)], labels: { ...labelMap, c: 'query' }, nowMinute: 30, ledger }).planned).toEqual([])
  })
})

describe('planTouches: an open ask older than the read window (review fix)', () => {
  // X at 0 got a first touch at 5, Y at 90 got a holding reply at 95, no team reply. At 180 the job reads only from 60
  // (X is gone), so buildAsks starts the ask at Y. The ledger entry for X is the same ask: no new first touch.
  const ledger = ledgerWith('X', { at: iso(OFFICE_BASE, 5), messageId: 'X' }, { at: iso(OFFICE_BASE, 95), messageId: 'Y', text: HOLDING_OFFICE[0] })

  it('carries the earlier entry over: nothing more is sent for Y or a later message', () => {
    const r = planTouches({
      now: new Date(OFFICE_BASE + 180 * MIN),
      messages: [msg('Y', 90), msg('Z', 170)],
      labels: labels({ Y: 'query', Z: 'query' }),
      ledger,
      enabledAt: ENABLED_AT,
      readFrom: iso(OFFICE_BASE, 60),
    })
    expect(r.planned).toEqual([])
  })

  it('a team reply inside the window ends the old ask: the next question gets its own first touch', () => {
    const r = planTouches({
      now: new Date(OFFICE_BASE + 180 * MIN),
      messages: [msg('Y', 90), msg('T', 100, 'team'), msg('Z', 170)],
      labels: labels({ Y: 'query', Z: 'question' }),
      ledger,
      enabledAt: ENABLED_AT,
      readFrom: iso(OFFICE_BASE, 60),
    })
    expect(r.planned).toMatchObject([{ kind: 'first', askId: 'Z', messageId: 'Z', label: 'question' }])
  })

  it('never gives a first touch to a message that already got a touch', () => {
    const only = ledgerWith('X', undefined, { at: iso(OFFICE_BASE, 95), messageId: 'Y', text: HOLDING_OFFICE[0] })
    // Entry older than the window floor is not carried, but Y itself was already answered.
    const r = planTouches({
      now: new Date(OFFICE_BASE + 100 * MIN),
      messages: [msg('Y', 90)],
      labels: labels({ Y: 'query' }),
      ledger: { version: 1, asks: { X: { ...only.asks.X, holding: { ...only.asks.X.holding!, at: iso(OFFICE_BASE, 50) } } } },
      enabledAt: ENABLED_AT,
      readFrom: iso(OFFICE_BASE, 60),
    })
    expect(r.planned).toEqual([])
    expect(r.skipped).toContainEqual({ messageId: 'Y', reason: 'already answered' })
  })
})
