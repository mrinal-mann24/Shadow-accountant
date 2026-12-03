import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/admin', () => ({
  createAdminSupabase: () => {
    throw new Error('no database in tests')
  },
}))

import { FIRST_TOUCH_OFFICE, HOLDING_OFFICE } from '@/lib/touches/templates'
import { computeClientMetrics } from './index'
import { toMetricMessages } from './load'

const TEAM = new Set(['9876543210'])
const OFFICE = '+91 98765 43210'
const CLIENT = '+91 99999 00000'
const row = (at: string, body: string, phone: string, direction = 'incoming') => ({
  message_timestamp: at,
  direction,
  sender_phone: phone,
  body,
})

describe('metrics and automatic touches (specs/touches-v1.md)', () => {
  it('drops our automatic touches, keeps human team replies and client messages', () => {
    const out = toMetricMessages(
      [
        row('2026-12-03T05:00:00Z', 'Please share the GST working', CLIENT),
        row('2026-12-03T05:05:00Z', FIRST_TOUCH_OFFICE.query, OFFICE, 'outgoing'),
        row('2026-12-03T05:06:00Z', 'One more thing, TDS too', CLIENT),
        row('2026-12-03T05:11:00Z', HOLDING_OFFICE[0], OFFICE),
        row('2026-12-03T06:00:00Z', 'Sharing both now', OFFICE),
      ],
      TEAM,
    )
    expect(out.map((m) => [m.direction, m.body])).toEqual([
      ['incoming', 'Please share the GST working'],
      ['incoming', 'One more thing, TDS too'],
      ['outgoing', 'Sharing both now'],
    ])
  })

  it('an automatic touch is not a first reply: the lag runs to the human reply', () => {
    const msgs = toMetricMessages(
      [
        row('2026-12-03T05:00:00Z', 'Please share the GST working', CLIENT),
        row('2026-12-03T05:05:00Z', FIRST_TOUCH_OFFICE.query, OFFICE, 'outgoing'),
        row('2026-12-03T06:00:00Z', 'Sharing it now', OFFICE),
      ],
      TEAM,
    )
    const m = computeClientMetrics(msgs, { now: new Date('2026-12-03T07:00:00Z'), timezone: 'Asia/Kolkata' })
    expect(m.firstReplyMedianMin).toBe(60)
  })

  it('a client message followed only by a touch stays unanswered', () => {
    const msgs = toMetricMessages(
      [
        row('2026-12-03T05:00:00Z', 'Please share the GST working', CLIENT),
        row('2026-12-03T05:05:00Z', FIRST_TOUCH_OFFICE.query, OFFICE, 'outgoing'),
      ],
      TEAM,
    )
    const m = computeClientMetrics(msgs, { now: new Date('2026-12-03T07:00:00Z'), timezone: 'Asia/Kolkata' })
    expect(m.firstReplyMedianMin).toBeNull()
    expect(m.unansweredCount).toBe(1)
  })
})
