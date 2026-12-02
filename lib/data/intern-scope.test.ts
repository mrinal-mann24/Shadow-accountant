// The intern role: an intern sees and works exactly the clients listed for them (their clients and sub-groups),
// whatever accountant those clients belong to, and nothing else.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ForbiddenError } from '@/lib/auth/roles'
import type { AppUser } from '@/lib/auth/types'
import { clearTeamNumbersCache, expandClientFamily } from '@/lib/team'
import { createFakeSupabase, type FakeTables } from './testing/fake-supabase'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))

import { getClient, listClients, listConversations, listMessages, updateConversation } from './index'
import { canAccessClient, scopedClientIds, scopeOf } from './scope'

const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()

function client(id: string, name: string, va: string | null, parent: string | null = null) {
  return {
    client_id: id, client_name: name, legal_name: null, va_id: va, status: 'active', deal_stage: null, whatsapp_group_name: null,
    council_enabled: true, parent_client_id: parent, email: null, gstin: null, entity_type: null, industry: null, city: null,
    state: null, onboarding_date: null, hubspot_deal_id: null, whatsapp_group_id: null,
  }
}

function ticket(id: string, clientId: string, va: string | null) {
  return {
    id, client_id: clientId, va_id: va, title: id, summary: id, status: 'open', tag: 'neutral', fault: null, client_tone: null,
    va_tone: null, sla_breached: false, opened_at: ago(3), opened_by: 'council', closed_at: null, last_message_at: ago(1),
    last_message_direction: 'incoming', message_count: 1, updated_at: ago(1),
  }
}

function fixtures(): FakeTables {
  return {
    vas: [{ va_id: 'va1', va_name: 'Ajith', email: 'ajith@example.com', status: 'active', whatsapp_number: null }],
    settings: [],
    clients: [
      client('c1', 'Leapmile', 'va1'),
      client('c2', 'Navekadashi', 'va1'),
      client('c3', 'BR Parlours Sales', 'va1', 'c2'),
      client('c4', 'Ayurpet', 'va1'),
    ],
    client_scores: [],
    client_score_history: [],
    conversations: [ticket('t1', 'c1', 'va1'), ticket('t2', 'c2', 'va1'), ticket('t3', 'c3', 'va1'), ticket('t4', 'c4', 'va1')],
    client_messages: [
      { message_id: 'm1', dedup_hash: 'A1', client_id: 'c2', message_timestamp: ago(2), body: 'Need GST', sender_name: 'Client', sender_phone: '918888888888', direction: 'incoming', message_type: 'chat', conversation_id: 't2' },
      { message_id: 'm2', dedup_hash: 'A2', client_id: 'c4', message_timestamp: ago(2), body: 'Ayurpet secret', sender_name: 'Client', sender_phone: '917777777777', direction: 'incoming', message_type: 'chat', conversation_id: 't4' },
    ],
    document_uploads: [],
    va_meeting_transcripts: [],
    client_contacts: [],
    message_processing_log: [],
  }
}

// Elina: Navekadashi and its store sub-group, nothing else of Ajith's book.
const elina: AppUser = { id: 'u9', email: 'elina@example.com', name: 'Elina', role: 'intern', vaId: null, clientIds: ['c2', 'c3'] }
const noClients: AppUser = { ...elina, id: 'u8', clientIds: [] }
// A broken user object (intern without a list) must see nothing, never the whole book.
const noList: AppUser = { id: 'u7', email: 'x@example.com', name: 'X', role: 'intern', vaId: 'va1' }
const ajith: AppUser = { id: 'u1', email: 'ajith@example.com', name: 'Ajith', role: 'senior_accountant', vaId: 'va1' }

let fake: ReturnType<typeof createFakeSupabase>
beforeEach(() => {
  fake = createFakeSupabase(fixtures())
  state.db = fake.client
  clearTeamNumbersCache()
})

describe('intern scope', () => {
  it('is exactly the client list, never the accountant book', async () => {
    expect(scopeOf(elina)).toEqual({ all: false, vaId: null, clientIds: ['c2', 'c3'] })
    expect(scopeOf(noList)).toEqual({ all: false, vaId: null, clientIds: [] })
    expect(await scopedClientIds(fake.client as never, elina)).toEqual(['c2', 'c3'])
    expect(await scopedClientIds(fake.client as never, noList)).toEqual([])
  })

  it('lists only their clients and sub-groups', async () => {
    expect((await listClients(elina)).map((c) => c.id).sort()).toEqual(['c2', 'c3'])
    expect(await listClients(elina, { vaId: 'va1' })).toEqual([])
    expect(await listClients(noClients)).toEqual([])
    expect(await listClients(noList)).toEqual([])
    expect((await listClients(ajith)).map((c) => c.id).sort()).toEqual(['c1', 'c2', 'c3', 'c4'])
  })

  it('opens only their clients', async () => {
    expect(await getClient(elina, 'c2')).not.toBeNull()
    expect(await getClient(elina, 'c4')).toBeNull()
    expect(await getClient(noClients, 'c2')).toBeNull()
    expect(await canAccessClient(fake.client as never, elina, 'c3')).toBe(true)
    expect(await canAccessClient(fake.client as never, elina, 'c1')).toBe(false)
    expect(await canAccessClient(fake.client as never, elina, 'missing')).toBe(false)
  })

  it('sees only their tickets and messages', async () => {
    expect((await listConversations(elina)).map((t) => t.id).sort()).toEqual(['t2', 't3'])
    expect(await listConversations(elina, { clientId: 'c4' })).toEqual([])
    expect((await listMessages(elina, 'c2')).map((m) => m.id)).toEqual(['m1'])
    expect(await listMessages(elina, 'c4')).toEqual([])
  })

  it('can close their own tickets, not anyone else\'s', async () => {
    await updateConversation(elina, 't2', { status: 'closed' })
    expect(fake.tables.conversations.find((r) => r.id === 't2')?.status).toBe('closed')
    await expect(updateConversation(elina, 't4', { status: 'closed' })).rejects.toBeInstanceOf(ForbiddenError)
    expect(fake.tables.conversations.find((r) => r.id === 't4')?.status).toBe('open')
  })
})

describe('expandClientFamily', () => {
  it('adds sub-groups and drops ids that are not clients', async () => {
    expect(await expandClientFamily(fake.client as never, ['c2', 'gone'])).toEqual(['c2', 'c3'])
    expect(await expandClientFamily(fake.client as never, [])).toEqual([])
  })
})
