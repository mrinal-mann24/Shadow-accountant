import { describe, expect, it } from 'vitest'
import * as L from './ledger'

const NOW = new Date('2026-12-30T10:30:00.000Z')
const later = (min: number) => new Date(NOW.getTime() + min * 60_000)
const smriti = { email: 'smriti@x.in', name: 'Smriti' }
const chat = { serviceUrl: 'https://teams.example', conversationId: 'conv', activityId: 'card' }

function draft(over: Partial<L.ClientMessage> = {}): L.ClientMessageLedger {
  return L.addDraft('m1', {
    clientId: 'c1', clientName: 'Nalin', groupId: '1203630', groupName: 'Ragnayor', text: 'Kindly update the data', ownWords: true,
    sendAt: null, requestedBy: smriti, createdAt: NOW.toISOString(), ...over,
  })(L.emptyLedger())!
}
const run = (l: L.ClientMessageLedger, ...changes: L.Change[]) => changes.reduce((acc, c) => c(acc)!, l)
const status = (l: L.ClientMessageLedger | null) => l?.messages.m1?.status

describe('client message record', () => {
  it('goes draft, approved, sending, sent, and each step works once', () => {
    const approved = L.approve('m1', smriti, chat, later(1))(draft())!
    expect(approved.messages.m1).toMatchObject({ status: 'approved', approvedBy: smriti, approvedAt: later(1).toISOString(), chat })
    expect(L.approve('m1', smriti, chat, later(2))(approved)).toBeNull()
    const sending = L.claim('m1', later(2))(approved)!
    expect(L.claim('m1', later(2))(sending)).toBeNull() // never twice
    expect(L.cancel('m1', later(2))(sending)).toBeNull() // too late to stop
    const sent = L.markEnded('m1', 'sent', later(3))(sending)!
    expect(status(sent)).toBe('sent')
    expect(L.markEnded('m1', 'unconfirmed', later(4))(sent)).toBeNull()
  })

  it('nothing is taken for sending without an approval', () => {
    expect(L.claim('m1', NOW)(draft())).toBeNull()
    expect(L.claim('nope', NOW)(draft())).toBeNull()
    expect(L.claim('toString', NOW)(draft())).toBeNull()
  })

  it('a cancelled message can never be approved or sent, before or after Approve', () => {
    const c1 = L.cancel('m1', NOW)(draft())!
    const c2 = run(draft(), L.approve('m1', smriti, chat, NOW), L.cancel('m1', NOW))
    for (const c of [c1, c2]) {
      expect(status(c)).toBe('cancelled')
      expect(L.approve('m1', smriti, chat, NOW)(c)).toBeNull()
      expect(L.claim('m1', NOW)(c)).toBeNull()
    }
  })

  it('an unanswered card closes after 24 hours, or at its own time when that is earlier', () => {
    const soon = draft({ sendAt: later(60).toISOString() })
    expect(L.approve('m1', smriti, chat, later(60))(soon)).toBeNull()
    expect(status(L.tidy(later(60))(soon))).toBe('expired')
    expect(L.tidy(later(59))(soon)).toBeNull()
    const far = draft({ sendAt: later(3 * 24 * 60).toISOString() })
    expect(L.approve('m1', smriti, chat, later(24 * 60))(far)).toBeNull()
    expect(status(L.tidy(later(24 * 60))(far))).toBe('expired')
  })

  it('once taken, only a clear refusal from WhatsApp counts as not sent', () => {
    const approved = L.approve('m1', smriti, chat, NOW)(draft())!
    expect(L.markNotSent('m1', 'late', NOW)(approved)!.messages.m1).toMatchObject({ status: 'not_sent', reason: 'late' })
    const sending = L.claim('m1', NOW)(approved)!
    expect(L.markNotSent('m1', 'late', NOW)(sending)).toBeNull()
    expect(status(L.markNotSent('m1', 'refused', NOW)(sending))).toBe('not_sent')
  })

  it('ended messages are dropped after 30 days, open ones never', () => {
    const cancelled = L.cancel('m1', NOW)(draft())!
    expect(L.tidy(later(29 * 24 * 60))(cancelled)).toBeNull()
    expect(L.tidy(later(31 * 24 * 60))(cancelled)!.messages).toEqual({})
    const approved = L.approve('m1', smriti, chat, NOW)(draft({ sendAt: later(100).toISOString() }))!
    expect(L.tidy(later(31 * 24 * 60))(approved)).toBeNull()
  })

  it('tells the person once: a second run waits, and it keeps trying for most of a day', () => {
    let l = run(draft(), L.approve('m1', smriti, chat, NOW), L.claim('m1', NOW), L.markEnded('m1', 'sent', NOW))
    expect(L.toTell(l, NOW).map((m) => m.id)).toEqual(['m1'])
    l = L.claimTell('m1', NOW)(l)!
    expect(L.claimTell('m1', NOW)(l)).toBeNull()
    expect(L.toTell(L.markTold('m1')(l)!, later(5))).toEqual([])
    expect(L.toTell(l, later(1))).toEqual([])
    const tries = [0]
    for (let min = 1; min < 48 * 60; min++) {
      const next = L.claimTell('m1', later(min))(l)
      if (next) {
        l = next
        tries.push(min)
      }
    }
    expect(tries).toHaveLength(L.MAX_TELLS)
    expect(tries.slice(0, 4)).toEqual([0, 2, 6, 14])
    expect(tries.at(-1)).toBeGreaterThan(16 * 60)
    expect(L.toTell(L.cancel('m1', NOW)(draft())!, NOW)).toEqual([])
  })

  it('a damaged record is not read as empty', () => {
    expect(L.parseLedger(null)).toEqual(L.emptyLedger())
    expect(L.parseLedger(JSON.stringify(draft()))).toEqual(draft())
    const bad = draft() as unknown as { messages: { m1: { status: string } } }
    bad.messages.m1.status = 'whatever'
    for (const v of ['{', '[]', '{"version":2,"messages":{}}', JSON.stringify(bad)]) expect(L.parseLedger(v)).toBeNull()
  })

  it('the switch is off unless it clearly says on', () => {
    for (const v of [null, '', '{', '[]', '{"all":"true"}', '{"clientIds":"c1"}', '{"clientIds":[]}', 'null']) {
      expect(L.isEnabled(L.parseEnabled(v), 'c1'), String(v)).toBe(false)
    }
    expect(L.isEnabled(L.parseEnabled('{"clientIds":["c1"]}'), 'c1')).toBe(true)
    expect(L.isEnabled(L.parseEnabled('{"clientIds":["c1"]}'), 'c2')).toBe(false)
    expect(L.isEnabled(L.parseEnabled('{"all":true}'), 'c2')).toBe(true)
  })
})
