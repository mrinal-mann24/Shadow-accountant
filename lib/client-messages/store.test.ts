import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createFakeSupabase } from '@/lib/data/testing/fake-supabase'
import type { Database } from '@/lib/db/types'
import { supabaseClientMessageStore } from './store'

vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => null }))

const SINCE = '2026-12-31T06:29:00.000Z'
const msg = (over: Record<string, unknown>) => ({
  client_id: 'c1', body: 'Kindly update\nthe data.', direction: 'outgoing', sender_phone: '919000000001', message_timestamp: '2026-12-31T06:30:05.000Z', ...over,
})
const seen = (rows: Record<string, unknown>[], text = 'Kindly update\nthe data.') =>
  supabaseClientMessageStore(createFakeSupabase({ client_messages: rows }).client as unknown as SupabaseClient<Database>, {
    teamNumbers: async () => new Set(['9000000002']),
  }).countInGroup('c1', text, SINCE, '919000000001')

describe('countInGroup', () => {
  it('finds our message, also when it was saved as incoming', async () => {
    expect(await seen([msg({})])).toBe(1)
    expect(await seen([msg({}), msg({})])).toBe(2)
    expect(await seen([msg({ direction: 'incoming' })])).toBe(1)
    expect(await seen([msg({ direction: 'incoming', sender_phone: '919000000002' })])).toBe(1)
  })

  it('does not take a client copy, another client, an older message or another text for it', async () => {
    expect(await seen([msg({ direction: 'incoming', sender_phone: '919876543210' })])).toBe(0)
    expect(await seen([msg({ client_id: 'c2' })])).toBe(0)
    expect(await seen([msg({ message_timestamp: '2026-12-31T06:00:00.000Z' })])).toBe(0)
    expect(await seen([msg({ body: 'Kindly update the data today.' })])).toBe(0)
  })
})
