import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyViewAs, ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import type { AppUser } from '@/lib/auth/types'
import { approveNudge, askApproval, setApprovalCards, startApprovedNudge, TRIAL_OVER } from '@/lib/touches/nudge-approval'
import { parseNudgeLedger, serialiseNudgeLedger } from '@/lib/touches/nudge-ledger'
import { emptyNudgeLedger, type NudgeLedger } from '@/lib/touches/nudge-plan'
import { REMINDERS_OFF } from '@/lib/touches/reminder-check'
import type { TouchMode } from '@/lib/touches/types'
import { createFakeSupabase, type FakeOptions } from './testing/fake-supabase'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))

import { APPROVAL_NOT_FOUND, APPROVAL_NOT_SAVED, approveReminder, followUpActionInReminder, markReminderReceived, moveReminderDate, openReminderApproval } from './index'

const asha: AppUser = { id: 'u1', email: 'asha@example.com', name: 'Asha', role: 'senior_accountant', vaId: 'va1' }
const ravi: AppUser = { id: 'u4', email: 'ravi@example.com', name: 'Ravi', role: 'senior_accountant', vaId: 'va2' }
const intern: AppUser = { id: 'u5', email: 'intern@example.com', name: 'Isha', role: 'intern', vaId: null, clientIds: ['c1'] }
const otherIntern: AppUser = { ...intern, id: 'u6', email: 'other@example.com', clientIds: ['c2'] }
const admin: AppUser = { id: 'u2', email: 'admin@example.com', name: 'Admin', role: 'admin', vaId: null }
const engineer: AppUser = { id: 'u3', email: 'eng@example.com', name: 'Eng', role: 'engineer', vaId: null }

// Wednesday 18 Nov 2026, 11:00 and 12:00 IST.
const ASKED = new Date('2026-11-18T05:30:00.000Z')
const NOW = new Date('2026-11-18T06:30:00.000Z')
const EVENING = new Date('2026-11-18T14:00:00.000Z')

const asked = (mode: TouchMode = 'live') =>
  setApprovalCards(
    askApproval(
      emptyNudgeLedger(),
      'ap1',
      {
        clientId: 'c1',
        mode,
        since: '2026-11-17T05:30:00.000Z',
        items: [
          { followUpId: 'f1', n: 1, phrase: 'the bank statement' },
          { followUpId: 'f2', n: 1, phrase: 'the sales invoices' },
        ],
      },
      ASKED,
    ),
    'ap1',
    [{ serviceUrl: 'https://teams.example', conversationId: 'conv', activityId: 'm1' }],
  )
const approvedLedger = () => {
  const r = approveNudge(asked(), 'ap1', 1, { email: ravi.email, name: ravi.name }, NOW)
  if (!r.ok) throw new Error(r.refusal)
  return r.ledger
}

let fake: ReturnType<typeof createFakeSupabase>
function seed(ledger: NudgeLedger | string = asked(), opts?: FakeOptions) {
  const doc = (id: string) => ({
    id, client_id: 'c1', conversation_id: null, kind: 'document', source_message_id: 'm1', item: id, due_at: null, status: 'open', resolved_at: null,
    resolved_by: null, resolved_message_id: null, resolved_upload_id: null, reminder_count: 0, last_reminded_at: null, escalated_at: null,
    created_at: '2026-11-17T05:30:00.000Z',
  })
  fake = createFakeSupabase(
    {
      vas: [{ va_id: 'va1', va_name: 'Asha', email: asha.email }],
      clients: [
        { client_id: 'c1', client_name: 'Alpha', va_id: 'va1' },
        { client_id: 'c2', client_name: 'Beta', va_id: 'va2' },
      ],
      conversations: [],
      client_messages: [{ message_id: 'm1', client_id: 'c1', message_timestamp: '2026-11-17T05:30:00.000Z', sender_name: 'Asha' }],
      follow_ups: [doc('f1'), doc('f2'), doc('other')],
      settings: [{ key: 'nudges_sent', value: typeof ledger === 'string' ? ledger : serialiseNudgeLedger(ledger), note: 'rev 1' }],
    },
    opts,
  )
  state.db = fake.client
}
const saved = () => parseNudgeLedger(fake.tables.settings[0].value as string).ledger.approvals!.ap1
const followUp = (id: string) => fake.tables.follow_ups.find((r) => r.id === id)!
const writes = () => fake.calls.filter((c) => c.op !== 'select')

beforeEach(() => {
  vi.stubEnv('NUDGES_MODE', 'live')
  seed()
  return () => vi.unstubAllEnvs()
})

describe('approveReminder', () => {
  it.each([['senior', asha], ['intern', intern], ['admin', admin]])('%s of the client: saved with name and time, nothing sent', async (_role, user) => {
    const r = await approveReminder(user, 'ap1', 1, NOW)
    expect(r).toMatchObject({ ok: true, view: { id: 'ap1', clientName: 'Alpha', vaId: 'va1', approval: { status: 'approved' } } })
    expect(saved()).toMatchObject({ status: 'approved', approvedBy: { email: user.email, name: user.name }, approvedAt: NOW.toISOString() })
    expect(writes().map((c) => c.table)).toEqual(['settings'])
  })

  it('refuses everyone else, and view as, without a write', async () => {
    const viewing = applyViewAs(engineer, { va_id: 'va1', va_name: 'Asha', email: asha.email })
    for (const user of [ravi, otherIntern, engineer]) {
      await expect(approveReminder(user, 'ap1', 1, NOW)).rejects.toBeInstanceOf(ForbiddenError)
      await expect(markReminderReceived(user, 'ap1', 'f1', NOW)).rejects.toBeInstanceOf(ForbiddenError)
    }
    await expect(approveReminder(viewing, 'ap1', 1, NOW)).rejects.toBeInstanceOf(ViewAsReadOnlyError)
    await expect(markReminderReceived(viewing, 'ap1', 'f1', NOW)).rejects.toBeInstanceOf(ViewAsReadOnlyError)
    expect(writes()).toEqual([])
  })

  it('refuses a second approval, an old text and a finished day, and returns the current state', async () => {
    seed(approvedLedger())
    expect(await approveReminder(asha, 'ap1', 1, NOW)).toMatchObject({ ok: false, refusal: 'already_answered', view: { approval: { approvedBy: { name: 'Ravi' } } } })
    seed()
    expect(await approveReminder(asha, 'ap1', 2, NOW)).toMatchObject({ ok: false, refusal: 'text_changed' })
    expect(await approveReminder(asha, 'ap1', 1, EVENING)).toMatchObject({ ok: false, refusal: 'expired' })
    expect(writes()).toEqual([])
  })

  it('refuses when the job would never send it: reminders off, or asked in the trial', async () => {
    vi.stubEnv('NUDGES_MODE', 'off')
    await expect(approveReminder(asha, 'ap1', 1, NOW)).rejects.toThrow(REMINDERS_OFF)
    vi.stubEnv('NUDGES_MODE', 'live')
    seed(asked('shadow'))
    await expect(approveReminder(asha, 'ap1', 1, NOW)).rejects.toThrow(TRIAL_OVER)
    expect(writes()).toEqual([])
  })

  it('an unknown id', async () => {
    for (const id of ['nope', '', 'constructor', '__proto__']) await expect(approveReminder(asha, id, 1, NOW)).rejects.toThrow(APPROVAL_NOT_FOUND)
  })

  it('never saves over a damaged ledger', async () => {
    const damaged = JSON.parse(serialiseNudgeLedger(asked()))
    damaged.items.bad = { nudges: 'x' }
    seed(JSON.stringify(damaged))
    await expect(approveReminder(asha, 'ap1', 1, NOW)).rejects.toThrow(APPROVAL_NOT_SAVED)
    await expect(markReminderReceived(asha, 'ap1', 'f1', NOW)).rejects.toThrow(APPROVAL_NOT_SAVED)
    expect(await openReminderApproval(asha, 'c1', NOW)).toBeNull()
    expect(writes()).toEqual([])
  })

  it('reads again when someone else saved first: their answer stands', async () => {
    let raced = false
    seed(asked(), {
      fail: ({ table, op }) => {
        if (table === 'settings' && op === 'update' && !raced) {
          raced = true
          fake.tables.settings[0] = { key: 'nudges_sent', value: serialiseNudgeLedger(approvedLedger()), note: 'rev 2' }
        }
        return null
      },
    })
    expect(await approveReminder(asha, 'ap1', 1, NOW)).toMatchObject({ ok: false, refusal: 'already_answered' })
    expect(saved().approvedBy?.name).toBe('Ravi')
  })

  it('keeps its answer when the job saved something else first, and gives up politely when it never gets through', async () => {
    let races = 1
    const opts: FakeOptions = {
      fail: ({ table, op }) => {
        if (table === 'settings' && op === 'update' && races-- > 0) fake.tables.settings[0].note = `rev x${races}`
        return null
      },
    }
    seed(asked(), opts)
    expect((await approveReminder(asha, 'ap1', 1, NOW)).ok).toBe(true)
    expect(saved().status).toBe('approved')
    races = 99
    seed(asked(), opts)
    await expect(approveReminder(asha, 'ap1', 1, NOW)).rejects.toThrow(APPROVAL_NOT_SAVED)
    expect(saved().status).toBe('waiting')
  })
})

describe('markReminderReceived', () => {
  it('takes the document out of the message first, then marks the follow-up done', async () => {
    const r = await markReminderReceived(intern, 'ap1', 'f1', NOW)
    expect(r).toMatchObject({ ok: true, view: { approval: { status: 'waiting', rev: 2, text: 'Hi, reminder for the sales invoices. Please share.' } } })
    expect(writes().map((c) => c.table)).toEqual(['settings', 'follow_ups'])
    expect(followUp('f1')).toMatchObject({ status: 'done', resolved_by: intern.email, resolved_at: NOW.toISOString() })
    expect(followUp('f2').status).toBe('open')
  })

  it('the last document: nothing is left to send', async () => {
    await markReminderReceived(asha, 'ap1', 'f1', NOW)
    expect(await markReminderReceived(asha, 'ap1', 'f2', NOW)).toMatchObject({ ok: true, view: { approval: { status: 'not_sent', reason: 'all_received' } } })
    expect(followUp('f2').status).toBe('done')
  })

  it('after the send or after the day: the message stays, the document is still marked done', async () => {
    const sending = startApprovedNudge(approvedLedger(), 'ap1', 1, 'live', NOW)
    for (const [ledger, now] of [[sending, NOW], [asked(), EVENING]] as const) {
      seed(ledger)
      expect((await markReminderReceived(asha, 'ap1', 'f1', now)).ok).toBe(true)
      expect(writes().map((c) => c.table)).toEqual(['follow_ups'])
      expect(followUp('f1').status).toBe('done')
    }
  })

  it('a failed second save says so and still returns the changed reminder; pressing again finishes it; a closed follow-up is no problem', async () => {
    let down = true
    seed(asked(), { fail: ({ table, op }) => (down && table === 'follow_ups' && op === 'update' ? { message: 'down' } : null) })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await markReminderReceived(asha, 'ap1', 'f1', NOW)).toMatchObject({ ok: true, notDone: true, view: { approval: { rev: 2 } } })
    expect(saved().received).toHaveLength(1)
    down = false
    expect((await markReminderReceived(asha, 'ap1', 'f1', NOW)).ok).toBe(true)
    expect(followUp('f1').status).toBe('done')
    expect((await markReminderReceived(asha, 'ap1', 'f1', NOW)).ok).toBe(true)
    expect(saved().received).toHaveLength(1)
  })

  it('pressed on an old card: also leaves the current reminder, which then needs a new approval', async () => {
    const items = [
      { followUpId: 'f1', n: 1 as const, phrase: 'the bank statement' },
      { followUpId: 'f2', n: 1 as const, phrase: 'the sales invoices' },
    ]
    const nextDay = new Date(NOW.getTime() + 24 * 60 * 60_000)
    const both = askApproval(asked(), 'ap2', { clientId: 'c1', mode: 'live', since: '2026-11-17T05:30:00.000Z', items }, new Date(nextDay.getTime() - 60_000))
    const ok = approveNudge(both, 'ap2', 1, { email: ravi.email, name: ravi.name }, nextDay)
    if (!ok.ok) throw new Error(ok.refusal)
    seed(ok.ledger)
    expect(await markReminderReceived(asha, 'ap1', 'f1', nextDay)).toMatchObject({ ok: true, view: { id: 'ap1' }, also: { id: 'ap2', approval: { rev: 2 } } })
    const current = parseNudgeLedger(fake.tables.settings[0].value as string).ledger.approvals!.ap2
    expect(current).toMatchObject({ status: 'waiting', text: 'Hi, reminder for the sales invoices. Please share.' })
    expect(current.items.map((x) => x.followUpId)).toEqual(['f2'])
    expect(writes().map((c) => c.table)).toEqual(['settings', 'follow_ups'])
  })

  it('the job starts sending first: the message stands, the document is still marked done', async () => {
    let raced = false
    seed(approvedLedger(), {
      fail: ({ table, op }) => {
        if (table === 'settings' && op === 'update' && !raced) {
          raced = true
          fake.tables.settings[0] = { key: 'nudges_sent', value: serialiseNudgeLedger(startApprovedNudge(approvedLedger(), 'ap1', 1, 'live', NOW)), note: 'rev 2' }
        }
        return null
      },
    })
    expect((await markReminderReceived(asha, 'ap1', 'f1', NOW)).ok).toBe(true)
    expect(saved()).toMatchObject({ status: 'sending', rev: 1 })
    expect(followUp('f1').status).toBe('done')
  })

  it('a document that is not in this reminder is left alone', async () => {
    expect(await markReminderReceived(asha, 'ap1', 'other', NOW)).toMatchObject({ ok: false, refusal: 'not_found' })
    expect(writes()).toEqual([])
  })
})

describe('followUpActionInReminder', () => {
  it('Done takes only that document out: the rest can still be approved and sent', async () => {
    seed(approvedLedger())
    const changed = await followUpActionInReminder(asha, 'f1', 'done', NOW)
    expect(changed).toMatchObject([{ id: 'ap1', approval: { status: 'waiting', rev: 2, items: [{ followUpId: 'f2' }] } }])
    expect(followUp('f1').status).toBe('done')
    expect((await approveReminder(asha, 'ap1', 2, NOW)).ok).toBe(true)
  })

  it.each([['cancel', 'follow_up_closed'], ['extend', 'no_longer_due']] as const)('%s stops the reminder at once', async (action, reason) => {
    expect(await followUpActionInReminder(asha, 'f1', action, NOW)).toMatchObject([{ id: 'ap1', approval: { status: 'not_sent', reason } }])
    expect(saved()).toMatchObject({ status: 'not_sent', reason })
    expect(await openReminderApproval(asha, 'c1', NOW)).toBeNull()
  })

  it('a new reminder date stops the reminder at once', async () => {
    const PILOT = '11111111-1111-4111-8111-111111111111' // touches_enabled only accepts uuids.
    const ledger = asked()
    ledger.approvals!.ap1.clientId = PILOT
    seed(ledger)
    fake.tables.clients[0].client_id = PILOT
    for (const row of fake.tables.follow_ups) Object.assign(row, { client_id: PILOT, item: 'Bank statement for October' })
    fake.tables.settings.push({
      key: 'touches_enabled',
      value: JSON.stringify({ clientIds: [PILOT], enabledAt: '2026-11-01T00:00:00Z', nudgesFrom: '2026-11-15T00:00:00Z' }),
    })
    expect(await moveReminderDate(asha, 'f1', '2026-11-19', '11:00', NOW)).toMatchObject([{ id: 'ap1', approval: { status: 'not_sent', reason: 'no_longer_due' } }])
    expect(followUp('f1').due_at).toBe('2026-11-19T05:30:00.000Z')
  })

  it('leaves a reminder alone when the document is not in it, or it is being sent', async () => {
    expect(await followUpActionInReminder(asha, 'other', 'done', NOW)).toEqual([])
    seed(startApprovedNudge(approvedLedger(), 'ap1', 1, 'live', NOW))
    expect(await followUpActionInReminder(asha, 'f1', 'cancel', NOW)).toEqual([])
    expect(saved().status).toBe('sending')
  })

  it('Done tries the follow-up once more, and still returns the changed reminder for its Teams cards', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let failures = 1
    seed(asked(), { fail: ({ table, op }) => (table === 'follow_ups' && op === 'update' && failures-- > 0 ? { message: 'down' } : null) })
    expect(await followUpActionInReminder(asha, 'f1', 'done', NOW)).toMatchObject([{ id: 'ap1', approval: { rev: 2 } }])
    expect(followUp('f1').status).toBe('done')
  })

  it('the follow-up is still closed when the reminder cannot be saved; nobody else gets in', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    seed(asked(), { fail: ({ table, op }) => (table === 'settings' && op === 'update' ? { message: 'down' } : null) })
    expect(await followUpActionInReminder(asha, 'f1', 'done', NOW)).toEqual([])
    expect(followUp('f1').status).toBe('done')
    seed()
    for (const action of ['done', 'cancel'] as const) {
      await expect(followUpActionInReminder(ravi, 'f1', action, NOW)).rejects.toBeInstanceOf(ForbiddenError)
    }
    await expect(followUpActionInReminder(engineer, 'f1', 'done', NOW)).rejects.toBeInstanceOf(ForbiddenError)
    expect(writes()).toEqual([])
  })
})

describe('openReminderApproval', () => {
  it('gives the page the exact text, and no emails or Teams ids', async () => {
    seed(approvedLedger())
    expect(await openReminderApproval(asha, 'c1', NOW)).toEqual({
      id: 'ap1',
      rev: 1,
      text: 'Hi, reminder for the bank statement and the sales invoices. Please share.',
      status: 'approved',
      trial: false,
      approvedBy: 'Ravi',
      items: [
        { followUpId: 'f1', name: 'the bank statement' },
        { followUpId: 'f2', name: 'the sales invoices' },
      ],
    })
  })

  it('is null out of scope, after the day, once it is being sent, and when reminders are off', async () => {
    expect(await openReminderApproval(ravi, 'c1', NOW)).toBeNull()
    expect(await openReminderApproval(ravi, 'c2', NOW)).toBeNull()
    expect(await openReminderApproval(asha, 'c1', EVENING)).toBeNull()
    vi.stubEnv('NUDGES_MODE', 'off')
    expect(await openReminderApproval(asha, 'c1', NOW)).toBeNull()
    vi.stubEnv('NUDGES_MODE', 'live')
    seed(asked('shadow')) // Asked in the trial, reminders are live now.
    expect(await openReminderApproval(asha, 'c1', NOW)).toBeNull()
    seed(startApprovedNudge(approvedLedger(), 'ap1', 1, 'live', NOW))
    expect(await openReminderApproval(asha, 'c1', NOW)).toBeNull()
  })
})
