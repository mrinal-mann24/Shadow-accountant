import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyViewAs, ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import type { AppUser } from '@/lib/auth/types'
import type { FollowUpRow } from '@/lib/followups/types'
import { createFakeSupabase, type FakeTables } from './testing/fake-supabase'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))

import { followUpAction, followUpReminderInfo, listDueFollowUps, listFollowUps, setFollowUpReminder } from './index'
import { isHistoryItem } from './followups'
import { istDate } from '@/lib/followups/dates'
import { askApproval } from '@/lib/touches/nudge-approval'
import { serialiseNudgeLedger } from '@/lib/touches/nudge-ledger'
import { emptyNudgeLedger } from '@/lib/touches/nudge-plan'
import { ASKED_TODAY, CLIENT_NOT_ON_REMINDERS, REMINDERS_OFF, REMINDERS_USED_UP, SENSITIVE_NO_REMINDER } from '@/lib/touches/reminder-check'

const asha: AppUser = { id: 'u1', email: 'asha@example.com', name: 'Asha', role: 'senior_accountant', vaId: 'va1' }
const admin: AppUser = { id: 'u2', email: 'admin@example.com', name: 'Admin', role: 'admin', vaId: null }
const engineer: AppUser = { id: 'u3', email: 'eng@example.com', name: 'Eng', role: 'engineer', vaId: null }

// Wednesday 18 Nov 2026, 12:00 IST.
const NOW = new Date('2026-11-18T06:30:00.000Z')

function fu(id: string, over: Partial<FollowUpRow> = {}): FollowUpRow {
  return {
    id,
    client_id: 'c1',
    conversation_id: null,
    kind: 'promise',
    source_message_id: 'm1',
    item: `item ${id}`,
    due_at: '2026-11-18T13:30:00.000Z',
    status: 'open',
    resolved_at: null,
    resolved_by: null,
    resolved_message_id: null,
    resolved_upload_id: null,
    reminder_count: 0,
    last_reminded_at: null,
    escalated_at: null,
    created_at: '2026-11-17T06:00:00.000Z',
    ...over,
  }
}

function fixtures(): FakeTables {
  return {
    vas: [
      { va_id: 'va1', va_name: 'Asha', email: 'asha@example.com' },
      { va_id: 'va2', va_name: 'Ravi', email: 'ravi@example.com' },
    ],
    clients: [
      { client_id: 'c1', client_name: 'Alpha', va_id: 'va1' },
      { client_id: 'c2', client_name: 'Beta', va_id: 'va2' },
    ],
    conversations: [],
    client_messages: [
      { message_id: 'm1', client_id: 'c1', message_timestamp: '2026-11-17T05:59:00.000Z', sender_name: 'Asha' },
    ],
    follow_ups: [
      fu('a-old', { created_at: '2026-11-10T06:00:00.000Z', due_at: '2026-11-12T13:30:00.000Z', status: 'missed' }),
      fu('a-new', { created_at: '2026-11-17T08:00:00.000Z', kind: 'document', due_at: '2026-11-19T13:30:00.000Z' }),
      fu('a-done', { created_at: '2026-11-16T08:00:00.000Z', status: 'done', resolved_by: 'ai' }),
      fu('a-rep', { created_at: '2026-11-15T08:00:00.000Z', kind: 'repeat_ask', due_at: null }),
      fu('a-late', { created_at: '2026-11-14T08:00:00.000Z', due_at: '2026-11-18T17:00:00.000Z' }), // 22:30 IST today
      fu('a-tomorrow', { created_at: '2026-11-14T09:00:00.000Z', due_at: '2026-11-18T18:30:00.000Z' }), // 00:00 IST 19th
      fu('b-due', { client_id: 'c2', created_at: '2026-11-11T06:00:00.000Z', due_at: '2026-11-11T13:30:00.000Z' }),
      fu('b-cancel', { client_id: 'c2', status: 'cancelled', due_at: '2026-11-01T13:30:00.000Z' }),
    ],
  }
}

let fake: ReturnType<typeof createFakeSupabase>
beforeEach(() => {
  fake = createFakeSupabase(fixtures())
  state.db = fake.client
})

const updates = () => fake.calls.filter((c) => c.table === 'follow_ups' && c.op === 'update')
const row = (id: string) => fake.tables.follow_ups.find((r) => r.id === id)

describe('listFollowUps', () => {
  it('open (default) is open + missed, newest first, with names', async () => {
    const out = await listFollowUps(asha, 'c1')
    expect(out.map((v) => v.id)).toEqual(['a-new', 'a-rep', 'a-tomorrow', 'a-late', 'a-old'])
    expect(out[0]).toMatchObject({ clientName: 'Alpha', vaId: 'va1', vaName: 'Asha', sourceSender: 'Asha' })
  })

  it('all includes closed items, and limit applies', async () => {
    expect((await listFollowUps(asha, 'c1', { status: 'all' })).map((v) => v.id)).toContain('a-done')
    expect(await listFollowUps(asha, 'c1', { status: 'all', limit: 2 })).toHaveLength(2)
  })

  it('a senior accountant gets [] for another accountant client; admin and engineer see it', async () => {
    expect(await listFollowUps(asha, 'c2')).toEqual([])
    expect((await listFollowUps(admin, 'c2')).map((v) => v.id)).toEqual(['b-due'])
    expect((await listFollowUps(engineer, 'c2')).map((v) => v.id)).toEqual(['b-due'])
    expect(await listFollowUps(admin, 'nope')).toEqual([])
  })

  it('view as is scoped to the target accountant', async () => {
    const viewing = applyViewAs(engineer, { va_id: 'va2', va_name: 'Ravi', email: 'ravi@example.com' })
    expect(await listFollowUps(viewing, 'c1')).toEqual([])
    expect((await listFollowUps(viewing, 'c2')).map((v) => v.id)).toEqual(['b-due'])
  })
})

describe('listDueFollowUps', () => {
  it('due by the end of today IST or a repeat ask, most overdue first, own clients only', async () => {
    const out = await listDueFollowUps(asha, { now: NOW })
    // a-tomorrow (00:00 IST on the 19th) and a-new (19th) are not due yet; a-done is closed.
    expect(out.map((v) => v.id)).toEqual(['a-old', 'a-rep', 'a-late'])
  })

  it('admin and engineer see every client', async () => {
    expect((await listDueFollowUps(admin, { now: NOW })).map((v) => v.id)).toEqual(['b-due', 'a-old', 'a-rep', 'a-late'])
    expect((await listDueFollowUps(engineer, { now: NOW, limit: 2 })).map((v) => v.id)).toEqual(['b-due', 'a-old'])
  })

  it('a senior accountant without an accountant record sees nothing', async () => {
    expect(await listDueFollowUps({ ...asha, vaId: null }, { now: NOW })).toEqual([])
  })

  it('since leaves out items due before it and repeat asks raised before it', async () => {
    // a-old is due 12 Nov; a-rep was raised 15 Nov.
    const since13 = new Date('2026-11-13T00:00:00+05:30')
    expect((await listDueFollowUps(asha, { now: NOW, since: since13 })).map((v) => v.id)).toEqual(['a-rep', 'a-late'])
    const since16 = new Date('2026-11-16T00:00:00+05:30')
    expect((await listDueFollowUps(asha, { now: NOW, since: since16 })).map((v) => v.id)).toEqual(['a-late'])
  })

  it('before gives what since leaves out: every due item is in exactly one of the two', async () => {
    const all = (await listDueFollowUps(asha, { now: NOW })).map((v) => v.id)
    for (const day of ['2026-11-13', '2026-11-16']) {
      const at = new Date(`${day}T00:00:00+05:30`)
      const older = (await listDueFollowUps(asha, { now: NOW, before: at })).map((v) => v.id)
      const recent = (await listDueFollowUps(asha, { now: NOW, since: at })).map((v) => v.id)
      expect([...older, ...recent].sort()).toEqual([...all].sort())
    }
    expect((await listDueFollowUps(asha, { now: NOW, before: new Date('2026-11-16T00:00:00+05:30') })).map((v) => v.id)).toContain('a-rep')
  })

  it('since keeps a repeat ask raised before it when it is due inside the window', async () => {
    fake.tables.follow_ups.push(
      fu('a-rep-due', { kind: 'repeat_ask', created_at: '2026-11-10T06:00:00.000Z', due_at: '2026-11-17T13:30:00.000Z' }),
    )
    const since16 = new Date('2026-11-16T00:00:00+05:30')
    expect((await listDueFollowUps(asha, { now: NOW, since: since16 })).map((v) => v.id)).toEqual(['a-rep-due', 'a-late'])
  })

  it('leaves out items found while scanning old messages (created over 24 h after the message)', async () => {
    fake.tables.client_messages.push(
      { message_id: 'm-old', client_id: 'c1', message_timestamp: '2026-10-25T06:00:00.000Z', sender_name: 'Asha' },
      { message_id: 'm-edge', client_id: 'c1', message_timestamp: '2026-11-16T06:00:00.000Z', sender_name: 'Asha' },
    )
    fake.tables.follow_ups.push(
      // Backfill: message 25 Oct, found 17 Nov. Most overdue, so it would lead the list.
      fu('a-hist', { source_message_id: 'm-old', due_at: '2026-10-27T13:30:00.000Z', status: 'missed' }),
      fu('a-hist-rep', { source_message_id: 'm-old', kind: 'repeat_ask', due_at: null }),
      // Exactly 24 h after the message is still live.
      fu('a-edge', { source_message_id: 'm-edge', created_at: '2026-11-17T06:00:00.000Z', due_at: '2026-11-10T13:30:00.000Z' }),
    )
    expect((await listDueFollowUps(asha, { now: NOW })).map((v) => v.id)).toEqual(['a-edge', 'a-old', 'a-rep', 'a-late'])
    // The limit counts only what is shown.
    expect((await listDueFollowUps(asha, { now: NOW, limit: 2 })).map((v) => v.id)).toEqual(['a-edge', 'a-old'])
    // The client page still lists them.
    expect((await listFollowUps(asha, 'c1')).map((v) => v.id)).toEqual(expect.arrayContaining(['a-hist', 'a-hist-rep']))
  })
})

describe('isHistoryItem', () => {
  it('is true only when created more than 24 h after the source message', () => {
    expect(isHistoryItem({ sourceAt: '2026-11-01T00:00:00.000Z', createdAt: '2026-11-02T00:00:00.001Z' })).toBe(true)
    expect(isHistoryItem({ sourceAt: '2026-11-01T00:00:00.000Z', createdAt: '2026-11-02T00:00:00.000Z' })).toBe(false)
    expect(isHistoryItem({ sourceAt: '2026-11-01T00:00:00.000Z', createdAt: '2026-11-01T00:15:00.000Z' })).toBe(false)
    expect(isHistoryItem({ sourceAt: 'bad', createdAt: '2026-11-02T00:00:00.000Z' })).toBe(false)
  })
})

describe('followUpAction', () => {
  it('done closes with the user and time', async () => {
    const view = await followUpAction(asha, 'a-late', 'done', NOW)
    expect(view).toMatchObject({ id: 'a-late', status: 'done', resolvedBy: 'asha@example.com', resolvedAt: NOW.toISOString() })
    expect(row('a-late')).toMatchObject({ status: 'done', resolved_by: 'asha@example.com', resolved_at: NOW.toISOString() })
  })

  it('cancel works on a missed item, and admin can act on any client', async () => {
    expect((await followUpAction(asha, 'a-old', 'cancel', NOW)).status).toBe('cancelled')
    expect((await followUpAction(admin, 'b-due', 'done', NOW)).resolvedBy).toBe('admin@example.com')
  })

  it('extend from a past deadline: next business day after now, 19:00 IST, reopened', async () => {
    const view = await followUpAction(asha, 'a-old', 'extend', NOW)
    expect(view).toMatchObject({ status: 'open', dueAt: '2026-11-19T13:30:00.000Z' })
  })

  it('extend on an escalated promise clears its alert state so it can remind and escalate again', async () => {
    fake.tables.follow_ups.push(
      fu('a-esc', {
        status: 'missed',
        due_at: '2026-11-17T13:30:00.000Z',
        reminder_count: 1,
        last_reminded_at: '2026-11-17T04:00:00.000Z',
        escalated_at: '2026-11-17T14:00:00.000Z',
      }),
    )
    const view = await followUpAction(asha, 'a-esc', 'extend', NOW)
    expect(view).toMatchObject({ status: 'open', dueAt: '2026-11-19T13:30:00.000Z', reminderCount: 0 })
    expect(row('a-esc')).toMatchObject({ status: 'open', escalated_at: null, reminder_count: 0 })
    // A promise keeps last_reminded_at (only documents use it, for the chase gap).
    expect(row('a-esc')?.last_reminded_at).toBe('2026-11-17T04:00:00.000Z')
  })

  it('extend on a chased document starts a fresh chase cycle', async () => {
    fake.tables.follow_ups.push(
      fu('a-chased', {
        kind: 'document',
        due_at: '2026-11-16T13:30:00.000Z',
        reminder_count: 3,
        last_reminded_at: '2026-11-17T05:00:00.000Z',
        escalated_at: '2026-11-18T04:00:00.000Z',
      }),
    )
    await followUpAction(asha, 'a-chased', 'extend', NOW)
    expect(row('a-chased')).toMatchObject({
      status: 'open',
      due_at: '2026-11-19T13:30:00.000Z',
      reminder_count: 0,
      last_reminded_at: null,
      escalated_at: null,
    })
  })

  it('done and cancel leave the alert state alone', async () => {
    fake.tables.follow_ups.push(fu('a-rem', { reminder_count: 2, escalated_at: '2026-11-18T04:00:00.000Z' }))
    await followUpAction(asha, 'a-rem', 'done', NOW)
    expect(row('a-rem')).toMatchObject({ reminder_count: 2, escalated_at: '2026-11-18T04:00:00.000Z' })
  })

  it('extend from a future deadline: next business day after it (Saturday to Monday)', async () => {
    fake.tables.follow_ups.push(fu('a-sat', { kind: 'document', due_at: '2026-11-21T13:30:00.000Z' }))
    expect((await followUpAction(asha, 'a-sat', 'extend', NOW)).dueAt).toBe('2026-11-23T13:30:00.000Z')
    expect((await followUpAction(asha, 'a-new', 'extend', NOW)).dueAt).toBe('2026-11-20T13:30:00.000Z')
  })

  it('extend with no deadline counts from now', async () => {
    fake.tables.follow_ups.push(fu('a-nodue', { kind: 'document', due_at: null }))
    expect((await followUpAction(asha, 'a-nodue', 'extend', NOW)).dueAt).toBe('2026-11-19T13:30:00.000Z')
  })

  it('a repeat ask cannot be extended', async () => {
    await expect(followUpAction(asha, 'a-rep', 'extend', NOW)).rejects.toThrow(
      'Only promises and document requests can be extended.',
    )
    expect(updates()).toHaveLength(0)
  })

  it('a closed item cannot be changed', async () => {
    await expect(followUpAction(asha, 'a-done', 'done', NOW)).rejects.toThrow('This follow-up is already closed.')
    await expect(followUpAction(admin, 'b-cancel', 'extend', NOW)).rejects.toThrow('This follow-up is already closed.')
    expect(updates()).toHaveLength(0)
  })

  it('a follow-up that does not exist', async () => {
    await expect(followUpAction(asha, 'nope', 'done', NOW)).rejects.toThrow('Follow-up not found.')
    await expect(followUpAction(asha, '', 'done', NOW)).rejects.toThrow('Follow-up not found.')
  })

  it('another accountant client is forbidden', async () => {
    await expect(followUpAction(asha, 'b-due', 'done', NOW)).rejects.toBeInstanceOf(ForbiddenError)
    expect(updates()).toHaveLength(0)
  })

  it('engineers cannot act, and view as is read only', async () => {
    await expect(followUpAction(engineer, 'a-late', 'done', NOW)).rejects.toBeInstanceOf(ForbiddenError)
    const viewing = applyViewAs(engineer, { va_id: 'va1', va_name: 'Asha', email: 'asha@example.com' })
    await expect(followUpAction(viewing, 'a-late', 'done', NOW)).rejects.toBeInstanceOf(ViewAsReadOnlyError)
    expect(updates()).toHaveLength(0)
  })
})

describe('setFollowUpReminder and followUpReminderInfo (Shadow must be able to send it)', () => {
  // A client in the reminder pilot needs a uuid id (settings touches_enabled only accepts uuids).
  const PILOT = '11111111-1111-4111-8111-111111111111'
  const sent = (n: number, at: string) => ({ at, n, mode: 'live', status: 'sent', text: 'Hi, reminder for the bank statement. Please share.' })
  const settings = (o: { pilot?: boolean; nudges?: number } = {}) => [
    {
      key: 'touches_enabled',
      value: JSON.stringify({
        clientIds: o.pilot === false ? [] : [PILOT],
        enabledAt: '2026-11-01T00:00:00Z',
        nudgesFrom: '2026-11-15T00:00:00Z',
      }),
    },
    {
      key: 'nudges_sent',
      value: JSON.stringify({
        version: 1,
        items: o.nudges
          ? { 'p-doc': { clientId: PILOT, nudges: Array.from({ length: o.nudges }, (_, k) => sent(k + 1, `2026-11-1${k + 5}T04:00:00.000Z`)) } }
          : {},
      }),
    },
  ]
  const seed = (o: { pilot?: boolean; nudges?: number } = {}) => {
    const t = fixtures()
    t.clients.push({ client_id: PILOT, client_name: 'Pilot Co', va_id: 'va1' })
    t.follow_ups.push(
      // Asked on 10 Nov, before reminders started for this client (15 Nov): a team-set time still sends.
      fu('p-doc', { client_id: PILOT, kind: 'document', item: 'Bank statement for October', due_at: '2026-11-19T13:30:00.000Z', created_at: '2026-11-10T06:00:00.000Z', reminder_count: 1, escalated_at: '2026-11-17T06:00:00.000Z' }),
      fu('p-fee', { client_id: PILOT, kind: 'document', item: 'Fee payment proof', created_at: '2026-11-16T06:00:00.000Z' }),
      fu('p-promise', { client_id: PILOT, kind: 'promise', item: 'Call back about GST' }),
    )
    t.settings = settings(o)
    fake = createFakeSupabase(t)
    state.db = fake.client
  }

  beforeEach(() => {
    vi.stubEnv('NUDGES_MODE', 'live')
    return () => vi.unstubAllEnvs()
  })

  it('sets the time and clears the alert state when Shadow can send it', async () => {
    seed()
    const view = await setFollowUpReminder(asha, 'p-doc', '2026-11-19', '11:00', NOW)
    expect(view.dueAt).toBe('2026-11-19T05:30:00.000Z')
    expect(row('p-doc')).toMatchObject({ due_at: '2026-11-19T05:30:00.000Z', status: 'open', reminder_count: 0, escalated_at: null })
  })

  it('refuses, with the reason and no write, when Shadow would not send it', async () => {
    seed({ pilot: false })
    await expect(setFollowUpReminder(asha, 'p-doc', '2026-11-19', '11:00', NOW)).rejects.toThrow(CLIENT_NOT_ON_REMINDERS)
    await expect(setFollowUpReminder(asha, 'a-new', '2026-11-19', '11:00', NOW)).rejects.toThrow(CLIENT_NOT_ON_REMINDERS)

    seed()
    await expect(setFollowUpReminder(asha, 'p-fee', '2026-11-19', '11:00', NOW)).rejects.toThrow(SENSITIVE_NO_REMINDER)

    seed({ nudges: 2 })
    await expect(setFollowUpReminder(asha, 'p-doc', '2026-11-19', '11:00', NOW)).rejects.toThrow(REMINDERS_USED_UP)

    seed()
    vi.stubEnv('NUDGES_MODE', 'off')
    await expect(setFollowUpReminder(asha, 'p-doc', '2026-11-19', '11:00', NOW)).rejects.toThrow(REMINDERS_OFF)
    expect(updates()).toHaveLength(0)
  })

  it('refuses a time later today once Shadow asked about the client today; tomorrow is fine', async () => {
    seed()
    const askedAt = new Date(NOW.getTime() - 60_000)
    const ledger = askApproval(emptyNudgeLedger(), 'ap1', { clientId: PILOT, mode: 'live', since: '2026-11-16T06:00:00.000Z', items: [{ followUpId: 'other', n: 1, phrase: 'the invoices' }] }, askedAt)
    fake.tables.settings.find((r) => r.key === 'nudges_sent')!.value = serialiseNudgeLedger(ledger)
    await expect(setFollowUpReminder(asha, 'p-doc', istDate(NOW.toISOString()), '18:00', NOW)).rejects.toThrow(ASKED_TODAY)
    expect(updates()).toHaveLength(0)
    await setFollowUpReminder(asha, 'p-doc', '2026-11-19', '11:00', NOW)
    expect(updates()).toHaveLength(1)
  })

  it('followUpReminderInfo tells the bot whether Shadow can remind, scoped to the user', async () => {
    seed({ nudges: 1 })
    expect(await followUpReminderInfo(asha, PILOT, 'p-doc')).toEqual({ kind: 'document', item: 'Bank statement for October', blocked: null })
    expect(await followUpReminderInfo(asha, PILOT, 'p-fee')).toMatchObject({ blocked: SENSITIVE_NO_REMINDER })
    expect(await followUpReminderInfo(asha, PILOT, 'p-promise')).toMatchObject({ kind: 'promise', blocked: null })
    expect(await followUpReminderInfo(asha, 'c1', 'a-new')).toMatchObject({ blocked: CLIENT_NOT_ON_REMINDERS })
    expect(await followUpReminderInfo(asha, 'c2', 'b-due')).toBeNull() // another accountant's client
    expect(await followUpReminderInfo(asha, PILOT, 'nope')).toBeNull()
  })
})
