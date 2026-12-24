import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { createFakeSupabase } from '@/lib/data/testing/fake-supabase'
import { FIRST_TOUCH_AFTER_HOURS, FIRST_TOUCH_OFFICE, HOLDING_OFFICE } from '@/lib/touches/templates'
import { REPLY_SCAN_ROWS, supabaseNotifyReads } from './notify-store'

type Row = { message_id: string; body: string | null }

/**
 * Just enough of the query builder for repliedTickets: client_messages rows per client (already filtered as the SQL
 * would: outgoing, after the last client message, on this ticket or not read yet). Records the row limit asked for.
 */
function fakeDb(rows: Record<string, Row[]>) {
  const limits: number[] = []
  const db = {
    from: () => {
      let clientId = ''
      const q = {
        select: () => q,
        eq: (col: string, v: string) => {
          if (col === 'client_id') clientId = v
          return q
        },
        gt: () => q,
        or: () => q,
        order: () => q,
        limit: (n: number) => {
          limits.push(n)
          return Promise.resolve({ data: (rows[clientId] ?? []).slice(0, n), error: null })
        },
      }
      return q
    },
  }
  return { db: db as unknown as SupabaseClient<Database>, limits }
}

const ticket = (id: string, clientId: string) => ({ id, clientId, lastMessageAt: '2026-12-03T05:00:00Z' })

describe('repliedTickets and automatic touches (specs/touches-v1.md)', () => {
  it('a client message followed only by our automatic touches is still waiting on us', async () => {
    const { db, limits } = fakeDb({
      c1: [
        { message_id: 't1', body: FIRST_TOUCH_OFFICE.query },
        { message_id: 't2', body: `  ${HOLDING_OFFICE[0].toUpperCase()}  ` },
      ],
      c2: [{ message_id: 't3', body: FIRST_TOUCH_AFTER_HOURS }, { message_id: 'r1', body: 'Done, sharing the challan now' }],
      c3: [{ message_id: 'r2', body: 'Will check and revert' }],
      c4: [],
    })
    const replied = await supabaseNotifyReads(db).repliedTickets([
      ticket('touched', 'c1'),
      ticket('answered', 'c2'),
      ticket('human', 'c3'),
      ticket('silent', 'c4'),
    ])
    expect([...replied].sort()).toEqual(['answered', 'human'])
    expect(limits.every((n) => n === REPLY_SCAN_ROWS)).toBe(true)
  })
})

describe('callRequests (specs/call-requests.md)', () => {
  const at = (day: number, min: number) => `2026-12-${day}T05:${min}:00Z`
  const m = (day: number, min: number, body: string, p: Record<string, unknown> = {}) => ({
    message_id: `${day}-${min}`, client_id: 'c1', body, direction: 'incoming', sender_phone: '919900000001',
    message_timestamp: at(day, min), conversation_id: 'w1', ...p,
  })
  const conv = (id: string, p: Record<string, unknown> = {}) => ({
    id, client_id: 'c1', status: 'open', last_message_direction: 'incoming', last_message_at: at(24, 40), opened_at: at(20, 10),
    opened_by: 'incoming', created_at: at(20, 10), va_id: null, sla_breached: false, title: 'T', summary: 'S', tag: null, ...p,
  })
  const read = async (messages: ReturnType<typeof m>[], convs = [conv('w1')]) => {
    const db = createFakeSupabase({ client_messages: messages, conversations: convs, vas: [] }).client as unknown as SupabaseClient<Database>
    const reads = supabaseNotifyReads(db, async () => new Set(['9800000001']))
    const got = await reads.callRequests([{ clientId: 'c1', clientName: 'Acme', vaId: null }], { lastMessageSince: at(24, 10) })
    return got.map((c) => [c.ticket.id, c.at])
  }

  it('finds the first request since our last message', async () => {
    const team = m(24, 15, 'Invoice shared above', { direction: 'outgoing' })
    expect(await read([m(24, 40, 'PLEASE CALL'), m(24, 30, 'ok'), m(24, 20, 'Call me please'), team, m(24, 11, 'Pl call')])).toEqual([['w1', at(24, 20)]])
  })

  it('a request on a later day is a new one, because a phone call is not visible here', async () => {
    expect(await read([m(24, 40, 'Please call again'), m(22, 20, 'Pl call')])).toEqual([['w1', at(24, 40)]])
  })

  it('is empty once anyone on our team wrote, on any ticket and from a phone saved as incoming', async () => {
    expect(await read([m(24, 30, 'Could you please connect', { direction: 'outgoing', conversation_id: null }), m(24, 20, 'Pl call')])).toEqual([])
    expect(await read([m(24, 30, 'Calling you now', { sender_phone: '919800000001', conversation_id: null }), m(24, 20, 'Pl call')])).toEqual([])
  })

  it('our automatic reply is not an answer; unread messages, closed and quiet tickets are left out', async () => {
    expect(await read([m(24, 30, FIRST_TOUCH_OFFICE.query, { direction: 'outgoing' }), m(24, 20, 'Pl call')])).toHaveLength(1)
    expect(await read([m(24, 30, 'Pl call', { conversation_id: null })])).toEqual([])
    expect(await read([m(24, 30, 'Pl call')], [conv('w1', { status: 'closed' })])).toEqual([])
    expect(await read([m(24, 30, 'Pl call')], [conv('w1', { last_message_at: at(23, 40) })])).toEqual([])
  })
})
