import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyViewAs, ForbiddenError, ViewAsReadOnlyError } from '@/lib/auth/roles'
import type { AppUser } from '@/lib/auth/types'
import { claim, parseLedger, type ClientMessageLedger } from '@/lib/client-messages/ledger'
import { SENDING_OFF } from '@/lib/client-messages/sending'
import { createFakeSupabase, type FakeOptions } from './testing/fake-supabase'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))

import { approveClientMessage, attachClientMessageCard, cancelClientMessage, clientMessageTarget, draftClientMessage } from './index'

const deeksha: AppUser = { id: 'u1', email: 'deeksha@x.in', name: 'Deeksha', role: 'senior_accountant', vaId: 'va1' }
const other: AppUser = { id: 'u2', email: 'ravi@x.in', name: 'Ravi', role: 'senior_accountant', vaId: 'va2' }
const smriti: AppUser = { id: 'u3', email: 'smriti@x.in', name: 'Smriti', role: 'intern', vaId: null, clientIds: ['c1'] }
const otherIntern: AppUser = { ...smriti, id: 'u4', email: 'nishi@x.in', clientIds: ['c2'] }
const admin: AppUser = { id: 'u5', email: 'admin@x.in', name: 'Admin', role: 'admin', vaId: null }
const engineer: AppUser = { id: 'u6', email: 'eng@x.in', name: 'Eng', role: 'engineer', vaId: null }
const viewing = applyViewAs(engineer, { va_id: 'va1', va_name: 'Deeksha', email: deeksha.email })

const NOW = new Date('2026-12-30T10:30:00.000Z') // Wednesday, 4:00 pm IST
const EVENING = new Date('2026-12-30T14:00:00.000Z')
const chat = { serviceUrl: 'https://teams.example', conversationId: 'conv', activityId: 'card' }
const input = { clientId: 'c1', text: 'Kindly update the December data', ownWords: true, date: '2026-12-31', time: '12:00' }

let fake: ReturnType<typeof createFakeSupabase>
function seed(o: { enabled?: string | null; client?: Record<string, unknown>; ledger?: string } = {}, opts?: FakeOptions) {
  const enabled = o.enabled === undefined ? '{"clientIds":["c1","c2"]}' : o.enabled
  fake = createFakeSupabase(
    {
      vas: [],
      clients: [
        { client_id: 'c1', client_name: 'Nalin', va_id: 'va1', status: 'active', whatsapp_group_id: '120363001', whatsapp_group_name: 'Ragnayor Foods', ...o.client },
        { client_id: 'c2', client_name: 'Beta', va_id: 'va2', status: 'active', whatsapp_group_id: '120363002', whatsapp_group_name: 'Beta' },
      ],
      settings: [
        ...(enabled === null ? [] : [{ key: 'client_messages_enabled', value: enabled, note: null }]),
        ...(o.ledger ? [{ key: 'client_messages', value: o.ledger, note: 'rev 1' }] : []),
      ],
    },
    { unique: { settings: [['key']] }, ...opts },
  )
  state.db = fake.client
}
const row = () => fake.tables.settings.find((r) => r.key === 'client_messages')
const ledger = () => parseLedger(row()?.value as string) as ClientMessageLedger
const writes = () => fake.calls.filter((c) => c.op !== 'select')

beforeEach(() => {
  vi.stubEnv('JOBS_WRITE_ENABLED', 'true')
  vi.stubEnv('JOBS_WRITE_ONLY', 'touches,client-messages')
  vi.stubEnv('PERISKOPE_API_KEY', 'test')
  vi.stubEnv('PERISKOPE_SEND_PHONE', '')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  seed()
  return () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  }
})

describe('client messages: who and what', () => {
  it.each([['senior accountant', deeksha], ['intern', smriti], ['admin', admin]])('%s of the client: draft, then approve; only settings are written', async (_r, user) => {
    const d = await draftClientMessage(user, input, NOW)
    expect(d).toMatchObject({ status: 'draft', clientName: 'Nalin', groupName: 'Ragnayor Foods', groupId: '120363001', text: input.text, sendAt: '2026-12-31T06:30:00.000Z' })
    await attachClientMessageCard(user, d.id, chat)
    const a = await approveClientMessage(user, d.id, chat, NOW)
    expect(a).toMatchObject({ status: 'approved', approvedBy: { email: user.email, name: user.name }, chat })
    expect(ledger().messages[d.id].status).toBe('approved')
    expect(new Set(writes().map((c) => c.table))).toEqual(new Set(['settings']))
  })

  it('refuses other people, engineers and view as, without a write', async () => {
    for (const u of [other, otherIntern, engineer]) {
      await expect(draftClientMessage(u, input, NOW)).rejects.toBeInstanceOf(ForbiddenError)
      await expect(clientMessageTarget(u, 'c1')).rejects.toBeInstanceOf(ForbiddenError)
    }
    await expect(draftClientMessage(viewing, input, NOW)).rejects.toBeInstanceOf(ViewAsReadOnlyError)
    expect(writes()).toEqual([])
  })

  it('only the person who asked may answer, even when another person has the same client', async () => {
    const d = await draftClientMessage(smriti, input, NOW)
    for (const u of [deeksha, admin, engineer]) {
      await expect(approveClientMessage(u, d.id, chat, NOW)).rejects.toBeInstanceOf(ForbiddenError)
      await expect(cancelClientMessage(u, d.id, NOW)).rejects.toBeInstanceOf(ForbiddenError)
    }
    await expect(approveClientMessage({ ...smriti, clientIds: [] }, d.id, chat, NOW)).rejects.toBeInstanceOf(ForbiddenError) // lost the client since
    expect(ledger().messages[d.id].status).toBe('draft')
  })

  it('refuses a bad text or time, and a client it is not switched on for', async () => {
    await expect(draftClientMessage(smriti, { ...input, text: 'password: Abc@123' }, NOW)).rejects.toThrow('does not send those')
    await expect(draftClientMessage(smriti, { ...input, time: '21:00' }, NOW)).rejects.toThrow('Monday to Saturday')
    for (const enabled of [null, '{', '{"clientIds":["c2"]}']) {
      seed({ enabled })
      await expect(draftClientMessage(smriti, input, NOW)).rejects.toThrow('not switched on')
      expect((await clientMessageTarget(smriti, 'c1')).blocked).toContain('not switched on')
    }
    seed({ client: { status: 'Inactive' } })
    await expect(draftClientMessage(smriti, input, NOW)).rejects.toThrow('inactive')
    for (const whatsapp_group_id of [null, '', 'not a group']) {
      seed({ client: { whatsapp_group_id } })
      await expect(draftClientMessage(smriti, input, NOW)).rejects.toThrow('no WhatsApp group')
    }
    seed()
    vi.stubEnv('JOBS_WRITE_ONLY', 'touches') // the job could never send it
    await expect(draftClientMessage(smriti, input, NOW)).rejects.toThrow(SENDING_OFF)
    expect(writes()).toEqual([])
  })
})

describe('client messages: the answer', () => {
  it('checks the switch, the group and the hours again at Approve', async () => {
    const d = await draftClientMessage(smriti, input, NOW)
    const client = fake.tables.clients[0]
    client.whatsapp_group_id = '120363999'
    await expect(approveClientMessage(smriti, d.id, chat, NOW)).rejects.toThrow('has changed')
    client.whatsapp_group_id = '120363001'
    fake.tables.settings[0].value = '{"clientIds":[]}'
    await expect(approveClientMessage(smriti, d.id, chat, NOW)).rejects.toThrow('not switched on')
    fake.tables.settings[0].value = '{"all":true}'
    const now = await draftClientMessage(smriti, { ...input, date: null, time: null }, NOW)
    await expect(approveClientMessage(smriti, now.id, chat, EVENING)).rejects.toThrow('Monday to Saturday')
    expect(Object.values(ledger().messages).map((m) => m.status)).toEqual(['draft', 'draft'])
  })

  it('a second click changes nothing; Cancel works until the job has taken it', async () => {
    const d = await draftClientMessage(smriti, input, NOW)
    await approveClientMessage(smriti, d.id, chat, NOW)
    const before = row()?.note
    expect((await approveClientMessage(smriti, d.id, chat, EVENING)).approvedAt).toBe(NOW.toISOString())
    expect(row()?.note).toBe(before)
    expect((await cancelClientMessage(smriti, d.id, NOW)).status).toBe('cancelled')
    expect((await approveClientMessage(smriti, d.id, chat, NOW)).status).toBe('cancelled')

    const two = await draftClientMessage(smriti, input, NOW)
    await approveClientMessage(smriti, two.id, chat, NOW)
    row()!.value = JSON.stringify(claim(two.id, NOW)(ledger()))
    expect((await cancelClientMessage(smriti, two.id, NOW)).status).toBe('sending')
  })

  it('never saves over a record it cannot read', async () => {
    seed({ ledger: '{"version":1,"messages":{"x":{"status":"odd"}}}' })
    await expect(draftClientMessage(smriti, input, NOW)).rejects.toThrow('could not be saved')
    expect(writes()).toEqual([])
  })

  it('an unknown card gives a clear line', async () => {
    await expect(approveClientMessage(smriti, 'nope', chat, NOW)).rejects.toThrow('not found')
  })
})
