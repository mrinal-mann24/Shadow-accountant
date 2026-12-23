import { beforeEach, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { createFakeSupabase, type FakeTables } from '@/lib/data/testing/fake-supabase'
import { TEST_CLIENT_IDS } from '@/lib/test-clients'
import { FIRST_TOUCH_OFFICE } from '@/lib/touches/templates'
import { closeNote } from './note'
import { CHAT_MESSAGES, supabaseTicketCheckStore, type TicketCheckStore } from './store'

const testClient = [...TEST_CLIENT_IDS][0]
const conv = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  client_id: 'c1',
  title: id,
  summary: 'S',
  status: 'open',
  opened_at: '2026-12-20T10:00:00Z',
  opened_by: 'incoming',
  last_message_at: '2026-12-22T10:00:00Z',
  updated_at: '2026-12-22T10:05:00.123456+00:00',
  closed_at: null,
  clients: { client_name: 'Alpha', status: 'Active', council_enabled: true },
  ...o,
})
const m = (id: string, at: string, o: Record<string, unknown> = {}) => ({
  message_id: id,
  client_id: 'c1',
  body: id,
  direction: 'incoming',
  sender_phone: '919000000001',
  sender_name: 'X',
  message_timestamp: at,
  conversation_id: 't1',
  ...o,
})

let tables: FakeTables
let store: TicketCheckStore
beforeEach(() => {
  tables = {
    conversations: [
      conv('t1'),
      conv('closed', { status: 'closed' }),
      conv('inactive', { clients: { client_name: 'Gone', status: 'Inactive', council_enabled: true } }),
      conv('council-off', { clients: { client_name: 'Off', status: 'Active', council_enabled: false } }),
      conv('test', { client_id: testClient }),
    ],
    council_verdicts: [],
    client_messages: [
      m('before', '2026-12-19T10:00:00Z'),
      m('ask', '2026-12-20T10:00:00Z'),
      m('other-client', '2026-12-21T10:00:00Z', { client_id: 'c2' }),
      m('loose', '2026-12-21T11:00:00Z', { conversation_id: null }),
      m('auto', '2026-12-21T12:00:00Z', { direction: 'outgoing', body: FIRST_TOUCH_OFFICE.query }),
      m('reply', '2026-12-22T10:00:00Z', { sender_phone: '+91 98765 43210' }),
    ],
  }
  store = supabaseTicketCheckStore(createFakeSupabase(tables).client as unknown as SupabaseClient<Database>)
})
const first = async () => (await store.openTickets())[0]

describe('openTickets', () => {
  it('returns open tickets of active clients, the test client only when named', async () => {
    expect((await store.openTickets()).map((t) => t.id)).toEqual(['t1'])
    expect((await store.openTickets([testClient])).map((t) => t.id)).toEqual(['test'])
  })
  it('knows when a ticket was closed by Shadow before and opened again', async () => {
    expect((await first()).closedBefore).toBeNull()
    tables.council_verdicts = [{ message_id: 'reply', final_decision: 'close', final_conv_id: 't1' }]
    expect((await first()).closedBefore).toBe('2026-12-22T10:00:00Z')
    const proof = { messageId: 'x', at: '2026-12-22T10:00:00Z', direction: 'outgoing' as const, quote: 'Filed' }
    tables.conversations[0].summary = closeNote('2026-12-23T12:05:10Z', proof)
    expect((await first()).closedBefore).toBe('2026-12-23T12:05:59.999Z')
  })
  it('still knows it when the council reopened it and rewrote the summary (the note is gone)', async () => {
    tables.council_verdicts = [{ message_id: 'reply', final_decision: 'reopen', final_conv_id: 't1' }]
    expect((await first()).closedBefore).toBe('2026-12-22T10:00:00Z')
  })
})

describe('chat', () => {
  it("reads this client's messages since the ticket opened, in order, without our automatic replies", async () => {
    const { messages, trimmed } = await store.chat(await first(), new Set(['9876543210']))
    expect(messages.map((x) => [x.id, x.direction, x.ticketId])).toEqual([
      ['ask', 'incoming', 't1'],
      ['loose', 'incoming', null],
      ['reply', 'outgoing', 't1'],
    ])
    expect(trimmed).toBe(false)
  })
  it('keeps the first ask when the chat is long, and says it was trimmed', async () => {
    tables.client_messages.push(
      ...Array.from({ length: CHAT_MESSAGES + 50 }, (_, i) => m(`n${i}`, new Date(Date.parse('2026-12-22T11:00:00Z') + i * 1000).toISOString())),
    )
    const { messages, trimmed } = await store.chat(await first(), new Set())
    expect(messages[0].id).toBe('ask')
    expect(messages.at(-1)!.id).toBe(`n${CHAT_MESSAGES + 49}`)
    expect(trimmed).toBe(true)
  })
})

describe('close', () => {
  const patch = { closedAt: '2026-12-23T12:00:00.000Z', summary: 'S note', readUpTo: '2026-12-22T10:00:00Z' }
  it('closes that one ticket', async () => {
    expect(await store.close(await first(), patch)).toBe(true)
    expect(tables.conversations[0]).toMatchObject({ status: 'closed', closed_at: patch.closedAt, summary: 'S note' })
    expect(tables.conversations.filter((c) => c.closed_at)).toHaveLength(1)
  })
  it('does nothing when a message the council has not read yet came in after the chat was read', async () => {
    const t = await first()
    tables.client_messages.push(m('late', '2026-12-23T11:59:30Z', { conversation_id: null }))
    expect(await store.close(t, patch)).toBe(false)
  })
  it('does nothing when somebody edited the ticket in between', async () => {
    const t = await first()
    tables.conversations[0].updated_at = '2026-12-23T11:59:30Z'
    expect(await store.close(t, patch)).toBe(false)
  })
  it('does nothing when it was closed or got a new message in between', async () => {
    const t = await first()
    tables.conversations[0].last_message_at = '2026-12-23T11:59:00Z'
    expect(await store.close(t, patch)).toBe(false)
    tables.conversations[0] = conv('t1', { status: 'closed' })
    expect(await store.close(t, patch)).toBe(false)
    expect(tables.conversations[0].closed_at).toBeNull()
  })
})
