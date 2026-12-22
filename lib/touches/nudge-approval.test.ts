import { describe, expect, it } from 'vitest'
import {
  approvalExpiry,
  approvalOver,
  approveNudge,
  askApproval,
  closeApproval,
  finishApprovedNudge,
  latestApproval,
  removeReceived,
  sendUnconfirmed,
  setApprovalCards,
  startApprovedNudge,
  type ApprovalResult,
} from './nudge-approval'
import { claimNudge, NUDGE_LEDGER_KEEP_MS, nudgesWithoutShadow, parseNudgeLedger, pruneNudgeLedger, recordNudge, serialiseNudgeLedger } from './nudge-ledger'
import { emptyNudgeLedger, type NudgeLedger } from './nudge-plan'
import { isNudgeText } from './nudge-text'

const A = 'client-a'
const SENIOR = { email: 'senior@example.com', name: 'Senior' }
const INTERN = { email: 'intern@example.com', name: 'Intern' }
const at = (ist: string) => new Date(`${ist}:00+05:30`)
// Thursday, 11:00 IST.
const NOW = at('2026-12-24T11:00')
const LATER = at('2026-12-24T12:00')
const SINCE = '2026-12-23T05:00:00.000Z'
const item = (followUpId: string, phrase: string, n = 1) => ({ followUpId, phrase, n })
const TWO = [item('f1', 'the bank statement'), item('f2', 'the purchase invoices')]

const ask = (items = TWO, mode: 'live' | 'shadow' = 'live', now = NOW) => askApproval(emptyNudgeLedger(), 'a1', { clientId: A, mode, items, since: SINCE }, now)
function ok(r: ApprovalResult): NudgeLedger {
  if (!r.ok) throw new Error(`refused: ${r.refusal}`)
  return r.ledger
}
const approved = (l = ask()) => ok(approveNudge(l, 'a1', 1, SENIOR, LATER))

describe('nudge approval', () => {
  it('asks with the exact text and ends at 18:30 IST that day', () => {
    const a = ask().approvals!.a1
    expect(a).toMatchObject({ status: 'waiting', rev: 1, text: 'Hi, reminder for the bank statement and the purchase invoices. Please share.' })
    expect(isNudgeText(a.text)).toBe(true)
    expect(a.expiresAt).toBe('2026-12-24T13:00:00.000Z')
    // 00:30 IST is still the previous day in UTC.
    expect(approvalExpiry(at('2026-12-24T00:30'))).toBe('2026-12-24T13:00:00.000Z')
  })

  it('asks once a day per client and mode, in office hours only', () => {
    const o = { clientId: A, mode: 'live' as const, items: TWO, since: SINCE }
    const closed = closeApproval(ask(), 'a1', 'client_replied')
    expect(() => askApproval(closed, 'a2', o, LATER)).toThrow(/today/)
    expect(() => askApproval(ask(), 'a2', o, at('2026-12-24T18:30'))).toThrow(/office hours/)
    expect(() => askApproval(ask(), 'a2', { ...o, items: [] }, LATER)).toThrow(/no items/)
    expect(() => askApproval(ask(), 'a1', o, at('2026-12-28T10:00'))).toThrow(/already used/)
    const next = askApproval(ask(), 'a2', o, at('2026-12-28T10:00'))
    expect(latestApproval(next, A, 'live')?.id).toBe('a2')
    expect(latestApproval(next, 'client-b', 'live')).toBeNull()
    expect(askApproval(ask(TWO, 'shadow'), 'a2', o, LATER).approvals!.a2.mode).toBe('live')
  })

  it('first approval wins and is recorded', () => {
    const l = approved()
    expect(l.approvals!.a1).toMatchObject({ status: 'approved', approvedBy: SENIOR, approvedAt: LATER.toISOString() })
    expect(approveNudge(l, 'a1', 1, INTERN, LATER)).toEqual({ ok: false, refusal: 'already_answered' })
    expect(approveNudge(l, 'nope', 1, INTERN, LATER)).toEqual({ ok: false, refusal: 'not_found' })
  })

  it('takes no answer from 18:30 on', () => {
    const close = at('2026-12-24T18:30')
    expect(approveNudge(ask(), 'a1', 1, SENIOR, at('2026-12-24T18:29')).ok).toBe(true)
    expect(approveNudge(ask(), 'a1', 1, SENIOR, close)).toEqual({ ok: false, refusal: 'expired' })
    expect(removeReceived(ask(), 'a1', 'f1', SENIOR, close)).toEqual({ ok: false, refusal: 'expired' })
    expect(approvalOver(ask().approvals!.a1, close)).toBe(true)
  })

  it('received: removes the document, rewrites the text, and an old card approves nothing', () => {
    const l = ok(removeReceived(ask(), 'a1', 'f1', INTERN, LATER))
    expect(l.approvals!.a1).toMatchObject({ status: 'waiting', rev: 2, text: 'Hi, reminder for the purchase invoices. Please share.' })
    expect(l.approvals!.a1.received).toEqual([{ followUpId: 'f1', by: INTERN, at: LATER.toISOString() }])
    expect(approveNudge(l, 'a1', 1, SENIOR, LATER)).toEqual({ ok: false, refusal: 'text_changed' })
    expect(removeReceived(l, 'a1', 'f1', SENIOR, LATER)).toEqual({ ok: false, refusal: 'already_answered' })
    expect(removeReceived(l, 'a1', 'f9', SENIOR, LATER)).toEqual({ ok: false, refusal: 'not_found' })
    expect(approveNudge(l, 'a1', 2, SENIOR, LATER).ok).toBe(true)
  })

  it('received after an approval cancels that approval', () => {
    const l = ok(removeReceived(approved(), 'a1', 'f1', INTERN, LATER))
    expect(l.approvals!.a1.status).toBe('waiting')
    expect(l.approvals!.a1.approvedBy).toBeUndefined()
    expect(() => startApprovedNudge(l, 'a1', 1, 'live', LATER)).toThrow(/not approved/)
  })

  it('all received: nothing is left to send', () => {
    const l = ok(removeReceived(ok(removeReceived(ask(), 'a1', 'f1', INTERN, LATER)), 'a1', 'f2', INTERN, LATER))
    expect(l.approvals!.a1).toMatchObject({ status: 'not_sent', reason: 'all_received', items: [] })
    expect(approveNudge(l, 'a1', 3, SENIOR, LATER)).toEqual({ ok: false, refusal: 'already_answered' })
    expect(parseNudgeLedger(serialiseNudgeLedger(l))).toEqual({ ledger: l, readable: true })
  })

  it('starts only an approved one, in its own mode and before 18:30', () => {
    expect(() => startApprovedNudge(ask(), 'a1', 1, 'live', LATER)).toThrow(/not approved/)
    expect(() => startApprovedNudge(emptyNudgeLedger(), 'a1', 1, 'live', LATER)).toThrow(/not approved/)
    expect(() => startApprovedNudge(approved(ask(TWO, 'shadow')), 'a1', 1, 'live', LATER)).toThrow(/another mode/)
    expect(() => startApprovedNudge(approved(), 'a1', 1, 'live', at('2026-12-24T18:31'))).toThrow(/expired/)
    expect(() => startApprovedNudge(approved(), 'a1', 1, 'live', at('2026-12-28T10:00'))).toThrow(/expired/)
  })

  it('refuses another text version, and ends a send whose result was lost', () => {
    expect(() => startApprovedNudge(approved(), 'a1', 2, 'live', LATER)).toThrow(/text has changed/)
    const l = startApprovedNudge(approved(), 'a1', 1, 'live', LATER)
    expect(sendUnconfirmed(l.approvals!.a1, at('2026-12-24T18:35'))).toBe(false)
    expect(sendUnconfirmed(l.approvals!.a1, at('2026-12-24T18:40'))).toBe(true)
    const ended = closeApproval(l, 'a1', 'unconfirmed')
    expect(ended.items.f1.nudges).toHaveLength(1) // still counts, so it is never sent again
    expect(parseNudgeLedger(serialiseNudgeLedger(ended)).readable).toBe(true)
    expect(() => closeApproval(ask(), 'a1', 'unconfirmed')).toThrow()
  })

  it('claims the approved text once, then records the result', () => {
    const l = startApprovedNudge(approved(), 'a1', 1, 'live', LATER)
    expect(l.approvals!.a1.status).toBe('sending')
    for (const id of ['f1', 'f2']) expect(l.items[id].nudges).toEqual([{ at: LATER.toISOString(), n: 1, mode: 'live', status: 'claimed', text: l.approvals!.a1.text }])
    expect(() => startApprovedNudge(l, 'a1', 1, 'live', LATER)).toThrow()
    expect(removeReceived(l, 'a1', 'f1', SENIOR, LATER)).toEqual({ ok: false, refusal: 'already_answered' })
    expect(() => closeApproval(l, 'a1', 'client_replied')).toThrow()

    const sent = finishApprovedNudge(l, 'a1', { status: 'sent', providerId: 'p1' })
    expect(sent.approvals!.a1).toMatchObject({ status: 'sent', approvedBy: SENIOR })
    expect(sent.items.f1.nudges[0]).toMatchObject({ status: 'sent', providerId: 'p1' })
    const failed = finishApprovedNudge(l, 'a1', { status: 'failed', error: 'down' })
    expect(failed.approvals!.a1).toMatchObject({ status: 'not_sent', reason: 'send_failed' })
    expect(failed.items.f1.nudges[0].status).toBe('failed')
  })

  it('sends only what is left after a document was received', () => {
    const l = startApprovedNudge(ok(approveNudge(ok(removeReceived(ask(), 'a1', 'f1', INTERN, LATER)), 'a1', 2, SENIOR, LATER)), 'a1', 2, 'live', LATER)
    expect(Object.keys(l.items)).toEqual(['f2'])
    expect(l.items.f2.nudges[0].text).toBe('Hi, reminder for the purchase invoices. Please share.')
    for (const x of [l, finishApprovedNudge(l, 'a1', { status: 'sent' })]) expect(parseNudgeLedger(serialiseNudgeLedger(x))).toEqual({ ledger: x, readable: true })
  })

  it('a trial reminder does not block the first live one', () => {
    const trial = claimNudge(emptyNudgeLedger(), A, [{ followUpId: 'f1', n: 1 }], 'Hi', NOW, 'shadow')
    const l = approved(askApproval(trial, 'a1', { clientId: A, mode: 'live', items: TWO, since: SINCE }, NOW))
    expect(startApprovedNudge(l, 'a1', 1, 'live', LATER).items.f1.nudges).toMatchObject([{ mode: 'live', status: 'claimed' }])
  })

  it('never stores what the reader would reject', () => {
    const card = { serviceUrl: 'https://teams.example', conversationId: 'c1', activityId: 'm1' }
    const l = setApprovalCards(approved(), 'a1', [{ ...card, activityId: '' }, card])
    expect(l.approvals!.a1.cards).toEqual([card])
    const user = { ...SENIOR, role: 'senior_accountant', clientIds: ['x'] }
    expect(ok(approveNudge(ask(), 'a1', 1, user, LATER)).approvals!.a1.approvedBy).toEqual(SENIOR)
    expect(ok(removeReceived(ask(), 'a1', 'f1', user, LATER)).approvals!.a1.received[0].by).toEqual(SENIOR)
    expect(() => approveNudge(ask(), 'a1', 1, { email: '', name: 'X' }, LATER)).toThrow(/email/)
    expect(() => ask([item('f1', '')])).toThrow(/wording/)
    for (const reason of ['already_messaged', 'expired'] as const) {
      expect(parseNudgeLedger(serialiseNudgeLedger(closeApproval(ask(), 'a1', reason))).readable).toBe(true)
    }
  })

  it('never changes the ledger it was given', () => {
    const l = ask()
    const before = JSON.stringify(l)
    approveNudge(l, 'a1', 1, SENIOR, LATER)
    removeReceived(l, 'a1', 'f1', SENIOR, LATER)
    closeApproval(l, 'a1', 'team_chased')
    expect(JSON.stringify(l)).toBe(before)
  })
})

describe('approvals in the stored ledger', () => {
  const full = () => setApprovalCards(approved(), 'a1', [{ serviceUrl: 'https://teams.example', conversationId: 'c1', activityId: 'm1' }])

  it('reads back what it wrote, and a ledger from before approvals is unchanged', () => {
    expect(parseNudgeLedger(serialiseNudgeLedger(full()))).toEqual({ ledger: full(), readable: true })
    const old = '{"version":1,"items":{"f1":{"clientId":"client-a","nudges":[]}}}'
    expect(parseNudgeLedger(old).readable).toBe(true)
    expect(serialiseNudgeLedger(parseNudgeLedger(old).ledger)).toBe(old)
  })

  it('is unreadable, so nothing is sent, when an approval is damaged', () => {
    const bad = (patch: Record<string, unknown>) => {
      const raw = JSON.parse(serialiseNudgeLedger(full()))
      raw.approvals.a1 = { ...raw.approvals.a1, ...patch }
      return parseNudgeLedger(JSON.stringify(raw))
    }
    expect(bad({}).readable).toBe(true)
    for (const patch of [{ approvedBy: undefined, approvedAt: undefined }, { items: [] }, { items: [{ followUpId: 'f1' }] }, { status: 'ok' }, { mode: 'x' }, { expiresAt: 'soon' }, { rev: 0 }, { text: '' }, { reason: 'x' }, { cards: null }]) {
      expect(bad(patch)).toMatchObject({ readable: false, ledger: { approvals: {} } })
    }
    expect(parseNudgeLedger('{"version":1,"items":{},"approvals":[]}').readable).toBe(false)
  })

  it('other ledger changes keep approvals; pruning and live mode drop only what they should', () => {
    let l = claimNudge(full(), 'client-b', [{ followUpId: 'g1', n: 1 }], 'Hi', NOW, 'live')
    l = recordNudge(l, [{ followUpId: 'g1', n: 1 }], { status: 'sent' })
    expect(l.approvals).toEqual(full().approvals)
    expect(pruneNudgeLedger(l, LATER).approvals).toEqual(full().approvals)
    expect(pruneNudgeLedger(l, new Date(NOW.getTime() + NUDGE_LEDGER_KEEP_MS + 1)).approvals).toEqual({})
    expect(nudgesWithoutShadow(l).approvals).toEqual(full().approvals)
    expect(nudgesWithoutShadow(ask(TWO, 'shadow')).approvals).toEqual({})
  })
})
