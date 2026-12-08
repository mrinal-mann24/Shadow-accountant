import { describe, expect, it } from 'vitest'
import {
  emptyNudgeLedger,
  isReceiptAck,
  isSensitiveItem,
  isTeamSetTime,
  itemWords,
  MAX_ITEMS_PER_NUDGE,
  mentionsItem,
  planNudges,
  reminderTime,
  type NudgeItem,
  type NudgeLedger,
  type SentNudge,
} from './nudge-plan'
import type { TouchMessage } from './types'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
// IST wall time as an instant. Dec 2026: Mon 30 Nov, Tue 1, Wed 2, Thu 3, Fri 4, Sat 5, Sun 6, Mon 7.
const ist = (ymd: string, hm: string): number => Date.parse(`${ymd}T${hm}:00+05:30`)
const isoIst = (ymd: string, hm: string): string => new Date(ist(ymd, hm)).toISOString()

const NOW = ist('2026-12-03', '11:30') // Thursday, office hours
const START = isoIst('2026-12-01', '00:00')

function item(id: string, askedAt: string, text = `Bank statement November 2026 ${id}`, clientId = A): NudgeItem {
  return { followUpId: id, clientId, item: text, askedAt }
}

function msg(id: string, at: string, from: TouchMessage['from'], body = 'hello', clientId = A): TouchMessage {
  return { id, clientId, at, body, messageType: 'chat', from }
}

function nudge(at: string, n = 1, status: SentNudge['status'] = 'shadow'): SentNudge {
  return { at, n, mode: 'shadow', status, text: 'reminder' }
}

function ledger(entries: Record<string, { clientId?: string; nudges: SentNudge[]; escalation?: SentNudge }>): NudgeLedger {
  const l = emptyNudgeLedger()
  for (const [id, e] of Object.entries(entries)) {
    l.items[id] = { clientId: e.clientId ?? A, nudges: e.nudges }
    if (e.escalation) l.items[id].escalation = e.escalation
  }
  return l
}

function plan(o: { items: NudgeItem[]; messages?: TouchMessage[]; ledger?: NudgeLedger; now?: number; startAt?: string }) {
  return planNudges({
    now: new Date(o.now ?? NOW),
    startAt: o.startAt ?? START,
    items: o.items,
    messages: o.messages ?? [],
    ledger: o.ledger ?? emptyNudgeLedger(),
  })
}

const reasons = (p: ReturnType<typeof plan>) => Object.fromEntries(p.skipped.map((s) => [s.followUpId, s.reason]))

describe('items', () => {
  it('treats logins, passwords, payments and identity documents as sensitive', () => {
    for (const s of ['GST portal login', 'Zomato password', 'OTP for bank', 'Payment proof', 'Fresh Aadhaar card picture', 'KYC documents']) {
      expect(isSensitiveItem(s), s).toBe(true)
    }
    for (const s of ['Bank statement November 2026', 'Purchase invoices', 'Salary register Ankur October 2026', 'Expense register']) {
      expect(isSensitiveItem(s), s).toBe(false)
    }
  })

  it('matches a team chase on the item words', () => {
    expect(itemWords('All purchase invoices uploaded to Drive')).toEqual(['purchase', 'invoice'])
    expect(mentionsItem('Hi, any update on the purchase invoices?', 'Purchase invoices for the month')).toBe(true)
    expect(mentionsItem('Hi, please share the bank statement', 'Purchase invoices for the month')).toBe(false)
    expect(mentionsItem('Need the register', 'Register')).toBe(true)
  })
})

describe('planNudges', () => {
  it('nudges 24 hours after the ask when the client has not replied', () => {
    const p = plan({ items: [item('f1', isoIst('2026-12-02', '10:00'))] })
    expect(p.planned).toEqual([{ clientId: A, items: [{ followUpId: 'f1', item: 'Bank statement November 2026 f1', n: 1 }], since: isoIst('2026-12-02', '10:00') }])
    expect(p.escalate).toEqual([])
  })

  it('waits until the 24 hours are up (no reminder an hour after the ask)', () => {
    for (const at of [isoIst('2026-12-03', '10:00'), isoIst('2026-12-02', '11:31')]) {
      const p = plan({ items: [item('f1', at)] })
      expect(p.planned, at).toEqual([])
      expect(reasons(p), at).toEqual({ f1: 'not due yet' })
    }
  })

  it('any client message after the ask stops the nudge; our own automatic messages do not', () => {
    const asked = isoIst('2026-12-02', '10:00')
    expect(reasons(plan({ items: [item('f1', asked)], messages: [msg('m1', isoIst('2026-12-02', '10:20'), 'client')] }))).toEqual({ f1: 'client replied' })
    expect(plan({ items: [item('f1', asked)], messages: [msg('m1', isoIst('2026-12-02', '10:20'), 'touch')] }).planned).toHaveLength(1)
    // A client message before the ask does not count.
    expect(plan({ items: [item('f1', asked)], messages: [msg('m1', isoIst('2026-12-02', '09:50'), 'client')] }).planned).toHaveLength(1)
  })

  it('Ayurpet, 4 Dec: the team thanking for the statement is not a chase and stops the reminders', () => {
    // 13:50 we asked, 14:16 the client sent the statement, 14:23 we thanked them. No reminder at 15:25, nor later.
    const p = plan({
      now: ist('2026-12-04', '15:25'),
      items: [item('f1', isoIst('2026-12-04', '13:50'), 'Bank statements')],
      messages: [
        msg('c1', isoIst('2026-12-04', '14:16'), 'client', '[File shared: Account_Statement_Report_04-12-2026_1415hrs.XLSX]'),
        msg('t1', isoIst('2026-12-04', '14:23'), 'team', 'Thanks for sharing the Bank Statements divyanshu'),
      ],
    })
    expect(p.planned).toEqual([])
    expect(reasons(p)).toEqual({ f1: 'team confirmed received' })
    // Also after a nudge already went out: no second nudge, no escalation.
    const later = plan({
      now: ist('2026-12-07', '11:00'),
      items: [item('f1', isoIst('2026-12-04', '13:50'), 'Bank statements')],
      messages: [msg('t1', isoIst('2026-12-04', '14:23'), 'team', 'Thanks for sharing the Bank Statements divyanshu')],
      ledger: ledger({ f1: { nudges: [nudge(isoIst('2026-12-04', '15:25'))] } }),
    })
    expect(later.planned).toEqual([])
    expect(later.escalate).toEqual([])
  })

  it('isReceiptAck: thanks or received is not a chase; "not received, please share" is', () => {
    for (const s of ['Thanks for sharing the Bank Statements divyanshu', 'Received the purchase invoices, thank you', 'Thank you for sending the GST invoices', 'Got the statement']) {
      expect(isReceiptAck(s), s).toBe(true)
    }
    for (const s of ['Not received the bank statement yet, please share', "We haven't received the invoices", 'Received only October, November is still pending', 'Hi, any update on the purchase invoices?', 'Please share the bank statement']) {
      expect(isReceiptAck(s), s).toBe(false)
    }
  })

  it('a team chase of the item restarts the 24 hours', () => {
    const p = plan({
      items: [item('f1', isoIst('2026-12-01', '09:30'), 'Purchase invoices for November')],
      messages: [msg('m1', isoIst('2026-12-03', '11:00'), 'team', 'Hi, any update on the purchase invoices?')],
    })
    expect(reasons(p)).toEqual({ f1: 'team chased it' })
  })

  it('Ayurpet, 7 Dec: no reminder an hour after our own message asked for the purchase invoices', () => {
    // Asked Fri 4 Dec 13:50. Mon 7 Dec 13:08 our team's update ended asking for the purchase invoices again.
    const ayurpet = (now: number, nudges: SentNudge[] = []) =>
      plan({
        now,
        items: [item('f1', isoIst('2026-12-04', '13:50'), 'Purchase invoices')],
        messages: [msg('t1', isoIst('2026-12-07', '13:08'), 'team', 'Also please upload the purchase invoices on the Drive folder')],
        ledger: ledger({ f1: { nudges } }),
      })
    const at1410 = ayurpet(ist('2026-12-07', '14:10'))
    expect(at1410.planned).toEqual([])
    expect(reasons(at1410)).toEqual({ f1: 'team chased it' })
    expect(ayurpet(ist('2026-12-08', '13:00')).planned).toEqual([])
    // 24 hours after our message: the first reminder.
    expect(ayurpet(ist('2026-12-08', '13:10')).planned[0].items[0].n).toBe(1)
    // The second only 24 hours after the first, then the alert 24 hours after that. Never a third reminder.
    const one = [nudge(isoIst('2026-12-08', '13:10'), 1)]
    expect(ayurpet(ist('2026-12-09', '13:00'), one).planned).toEqual([])
    expect(ayurpet(ist('2026-12-09', '13:15'), one).planned[0].items[0].n).toBe(2)
    const two = [...one, nudge(isoIst('2026-12-09', '13:15'), 2)]
    const waiting = ayurpet(ist('2026-12-10', '12:00'), two)
    expect(waiting.planned).toEqual([])
    expect(waiting.escalate).toEqual([])
    const alert = ayurpet(ist('2026-12-10', '13:20'), two)
    expect(alert.planned).toEqual([])
    expect(alert.escalate).toEqual([{ followUpId: 'f1', clientId: A, item: 'Purchase invoices' }])
  })

  it('skips sensitive items, asks before the start and old asks', () => {
    const p = plan({
      items: [
        item('s1', isoIst('2026-12-03', '09:30'), 'GST portal login and password'),
        item('o1', isoIst('2026-11-30', '10:00')),
        item('b1', 'not a time'),
      ],
    })
    expect(reasons(p)).toEqual({ s1: 'sensitive item', o1: 'asked before nudges started', b1: 'bad time' })
    const old = plan({ items: [item('x1', isoIst('2026-11-20', '10:00'))], startAt: isoIst('2026-11-01', '00:00') })
    expect(reasons(old)).toEqual({ x1: 'too old' })
  })

  it('only in office hours, once a day per group, at most 3 items, oldest first', () => {
    const asked = (hm: string) => isoIst('2026-12-02', hm)
    const items = [item('f4', asked('10:15')), item('f1', asked('09:30')), item('f3', asked('10:05')), item('f2', asked('10:00'))]
    expect(reasons(plan({ items, now: ist('2026-12-03', '19:00') }))).toEqual({ f1: 'after hours', f2: 'after hours', f3: 'after hours', f4: 'after hours' })

    const p = plan({ items })
    expect(p.planned).toHaveLength(1)
    expect(p.planned[0].items.map((x) => x.followUpId)).toEqual(['f1', 'f2', 'f3'])
    expect(p.planned[0].items).toHaveLength(MAX_ITEMS_PER_NUDGE)
    expect(p.planned[0].since).toBe(asked('10:05'))
    expect(reasons(p)).toEqual({ f4: 'item limit, next day' })

    const today = ledger({ other: { nudges: [nudge(isoIst('2026-12-03', '10:00'))] } })
    expect(reasons(plan({ items: [item('f1', asked('09:30'))], ledger: today }))).toEqual({ f1: 'already nudged today' })
  })

  it('plans one message per client group', () => {
    const asked = isoIst('2026-12-02', '10:00')
    const p = plan({ items: [item('a1', asked), item('b1', asked, 'Sales register', B)] })
    expect(p.planned.map((x) => x.clientId).sort()).toEqual([A, B].sort())
  })

  it('the second nudge comes 24 hours after the first', () => {
    const asked = isoIst('2026-12-01', '10:00')
    const p = plan({ items: [item('f1', asked)], ledger: ledger({ f1: { nudges: [nudge(isoIst('2026-12-02', '11:00'))] } }) })
    expect(p.planned[0].items[0].n).toBe(2)
    expect(p.planned[0].since).toBe(isoIst('2026-12-02', '11:00'))
    const early = plan({ items: [item('f1', asked)], ledger: ledger({ f1: { nudges: [nudge(isoIst('2026-12-02', '15:00'))] } }) })
    expect(reasons(early)).toEqual({ f1: 'not due yet' })
  })

  it('after 2 nudges and no reply, escalates once, at any hour', () => {
    const asked = isoIst('2026-12-01', '10:00')
    const two = [nudge(isoIst('2026-12-01', '11:00'), 1), nudge(isoIst('2026-12-02', '11:00'), 2)]
    const p = plan({ items: [item('f1', asked)], ledger: ledger({ f1: { nudges: two } }), now: ist('2026-12-03', '20:00') })
    expect(p.escalate).toEqual([{ followUpId: 'f1', clientId: A, item: 'Bank statement November 2026 f1' }])
    expect(p.planned).toEqual([])

    const waiting = ledger({ f1: { nudges: [nudge(isoIst('2026-12-02', '11:00'), 1), nudge(isoIst('2026-12-03', '11:00'), 2)] } })
    expect(reasons(plan({ items: [item('f1', asked)], ledger: waiting }))).toEqual({ f1: 'max nudges, waiting to escalate' })

    const replied = plan({ items: [item('f1', asked)], ledger: ledger({ f1: { nudges: two } }), messages: [msg('m1', isoIst('2026-12-02', '12:00'), 'client')] })
    expect(reasons(replied)).toEqual({ f1: 'client replied' })

    const done = ledger({ f1: { nudges: two, escalation: nudge(isoIst('2026-12-02', '13:00'), 0) } })
    expect(reasons(plan({ items: [item('f1', asked)], ledger: done }))).toEqual({ f1: 'already escalated' })
  })

  it('never puts item or message text in skip reasons', () => {
    const p = plan({ items: [item('f1', isoIst('2026-12-03', '11:00'), 'Secret bank statement')], messages: [msg('m1', isoIst('2026-12-03', '11:10'), 'client', 'private words')] })
    expect(JSON.stringify(p.skipped)).not.toMatch(/Secret|private/)
  })
})

describe('agreed date (client ETA, team note after a call, Extend)', () => {
  // Asked Tue 10:00. Client replied Tue 11:00 "will send by Thursday": due_at moved to Thu 3 Dec 19:00.
  const asked = isoIst('2026-12-01', '10:00')
  const etaReply = msg('c1', isoIst('2026-12-01', '11:00'), 'client', 'Will send by Thursday')
  const hold = isoIst('2026-12-03', '19:00')
  const held = (extra: Partial<NudgeItem> = {}): NudgeItem => ({ ...item('a', asked), holdUntil: hold, ...extra })

  it('a day-only date (19:00 IST) is reminded at 09:30 IST that day; a set time is kept', () => {
    expect(new Date(reminderTime(ist('2026-12-10', '19:00'))).toISOString()).toBe(isoIst('2026-12-10', '09:30'))
    expect(new Date(reminderTime(ist('2026-12-10', '11:00'))).toISOString()).toBe(isoIst('2026-12-10', '11:00'))
    expect(new Date(reminderTime(ist('2026-12-10', '19:01'))).toISOString()).toBe(isoIst('2026-12-10', '19:01'))
  })

  it('sends nothing before 09:30 on the ETA day', () => {
    const p = plan({ items: [held()], messages: [etaReply], now: ist('2026-12-03', '09:25') })
    expect(p.planned).toEqual([])
    expect(reasons(p).a).toBe('waiting for the agreed date')
  })

  it('reminds on the ETA day at 09:30 (before 10 AM) when nothing came, despite the ETA reply', () => {
    const p = plan({ items: [held()], messages: [etaReply], now: ist('2026-12-03', '09:30') })
    expect(p.planned).toHaveLength(1)
    expect(p.planned[0].items).toEqual([{ followUpId: 'a', item: held().item, n: 1 }])
    expect(p.planned[0].since).toBe(isoIst('2026-12-03', '09:30'))
  })

  it('then one more reminder 24 hours later, then the alert 24 hours after that', () => {
    const one = ledger({ a: { nudges: [nudge(isoIst('2026-12-03', '09:30'), 1)] } })
    expect(plan({ items: [held()], messages: [etaReply], ledger: one, now: ist('2026-12-03', '18:00') }).planned).toEqual([])
    expect(plan({ items: [held()], messages: [etaReply], ledger: one, now: ist('2026-12-04', '09:29') }).planned).toEqual([])
    const p = plan({ items: [held()], messages: [etaReply], ledger: one, now: ist('2026-12-04', '09:30') })
    expect(p.planned[0].items[0].n).toBe(2)

    const two = ledger({ a: { nudges: [nudge(isoIst('2026-12-03', '09:30'), 1), nudge(isoIst('2026-12-04', '09:30'), 2)] } })
    expect(plan({ items: [held()], messages: [etaReply], ledger: two, now: ist('2026-12-05', '09:29') }).escalate).toEqual([])
    expect(plan({ items: [held()], messages: [etaReply], ledger: two, now: ist('2026-12-05', '09:30') }).escalate).toEqual([
      { followUpId: 'a', clientId: A, item: held().item },
    ])
  })

  it('an ETA on a weekend day is reminded the next office morning', () => {
    const sat = held({ holdUntil: isoIst('2026-12-05', '19:00') })
    expect(plan({ items: [sat], messages: [etaReply], now: ist('2026-12-05', '09:30') }).planned).toEqual([])
    expect(plan({ items: [sat], messages: [etaReply], now: ist('2026-12-07', '09:30') }).planned).toHaveLength(1)
  })

  it('a client reply to the ETA-day reminder stops the second one', () => {
    const one = ledger({ a: { nudges: [nudge(isoIst('2026-12-03', '09:30'), 1)] } })
    const later = msg('c2', isoIst('2026-12-03', '10:00'), 'client', 'Sending in an hour')
    const p = plan({ items: [held()], messages: [etaReply, later], ledger: one, now: ist('2026-12-04', '10:00') })
    expect(p.planned).toEqual([])
    expect(reasons(p).a).toBe('client replied')
  })

  it('"will send today" waits for the end of that day, then reminds the next office morning', () => {
    const today = msg('c3', isoIst('2026-12-01', '15:00'), 'client', 'Will send today')
    const sameDay = held({ holdUntil: isoIst('2026-12-01', '19:00') })
    const p = plan({ items: [sameDay], messages: [today], now: ist('2026-12-01', '16:00') })
    expect(p.planned).toEqual([])
    expect(reasons(p).a).toBe('waiting for the agreed date')
    const next = plan({ items: [sameDay], messages: [today], now: ist('2026-12-02', '09:30') })
    expect(next.planned).toHaveLength(1)
    expect(next.planned[0].since).toBe(isoIst('2026-12-01', '19:00'))
  })

  it('a team-set time is reminded at that exact time', () => {
    const set = held({ holdUntil: isoIst('2026-12-10', '11:00') })
    expect(plan({ items: [set], messages: [etaReply], now: ist('2026-12-10', '10:59') }).planned).toEqual([])
    const p = plan({ items: [set], messages: [etaReply], now: ist('2026-12-10', '11:00') })
    expect(p.planned).toHaveLength(1)
    expect(p.planned[0].since).toBe(isoIst('2026-12-10', '11:00'))
  })

  it('a team-set time sends even for an ask from before nudges started; a client ETA on such an ask does not', () => {
    // Like Down The Rabbit Hole, 8 Dec: asked 1 Dec, reminders started for the client on 3 Dec.
    const startAt = isoIst('2026-12-03', '17:20')
    const old = item('a', isoIst('2026-12-01', '15:48'))
    expect(isTeamSetTime(ist('2026-12-10', '09:30'))).toBe(true)
    expect(isTeamSetTime(ist('2026-12-10', '19:00'))).toBe(false)
    expect(isTeamSetTime(-Infinity)).toBe(false)

    const set = { ...old, holdUntil: isoIst('2026-12-10', '09:30') }
    expect(reasons(plan({ items: [set], startAt, now: ist('2026-12-10', '09:25') })).a).toBe('waiting for the agreed date')
    const p = plan({ items: [set], startAt, now: ist('2026-12-10', '09:30') })
    expect(p.planned[0].items).toEqual([{ followUpId: 'a', item: old.item, n: 1 }])

    const eta = { ...old, holdUntil: isoIst('2026-12-10', '19:00') }
    expect(reasons(plan({ items: [eta], startAt, now: ist('2026-12-10', '09:30') })).a).toBe('asked before nudges started')
    expect(reasons(plan({ items: [old], startAt, now: ist('2026-12-10', '09:30') })).a).toBe('asked before nudges started')
  })

  it('continues the count: a reminder sent before the date makes the ETA-day one the second', () => {
    const one = ledger({ a: { nudges: [nudge(isoIst('2026-12-01', '12:00'), 1)] } })
    const p = plan({ items: [held()], messages: [etaReply], ledger: one, now: ist('2026-12-03', '09:30') })
    expect(p.planned[0].items[0].n).toBe(2)
  })

  it('measures the 7-day limit from the agreed date', () => {
    const old = { ...item('a', isoIst('2026-11-20', '10:00')), holdUntil: hold }
    const p = plan({ items: [old], startAt: isoIst('2026-11-01', '00:00'), now: ist('2026-12-07', '10:00') })
    expect(p.planned).toHaveLength(1)
  })

  it('an unreadable agreed date is ignored', () => {
    const p = plan({ items: [held({ holdUntil: 'not a date' })], now: ist('2026-12-02', '11:30') })
    expect(p.planned).toHaveLength(1)
  })
})
