import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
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
        { message_id: 't2', body: `  ${HOLDING_OFFICE[1].toUpperCase()}  ` },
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
