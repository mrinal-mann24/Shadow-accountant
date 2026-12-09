import { describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from './testing/fake-supabase'

vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => null }))

import { SCORE_MAX_AGE_HOURS, freshScore, loadScores } from './clients'
import type { Db } from './scope'

const NOW = new Date('2026-12-09T06:30:00Z')
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()
const row = (client_id: string, computed_at: string | null) => ({ client_id, service_score: 80, unanswered_count: 2, computed_at })

describe('freshScore', () => {
  it('keeps a score computed within SCORE_MAX_AGE_HOURS', () => {
    const r = row('a', hoursAgo(5))
    expect(freshScore(r, NOW)).toBe(r)
    expect(freshScore(row('a', hoursAgo(SCORE_MAX_AGE_HOURS)), NOW)).toBeDefined()
  })

  it('treats an older score as unscored', () => {
    expect(SCORE_MAX_AGE_HOURS).toBe(50)
    expect(freshScore(row('a', hoursAgo(SCORE_MAX_AGE_HOURS + 0.1)), NOW)).toBeUndefined()
    expect(freshScore(row('a', '2026-12-03T06:30:00Z'), NOW)).toBeUndefined()
  })

  it('keeps the previous day score through one failed daily run (07:00 IST run, read before the next one)', () => {
    // Computed 8 Dec 07:00 IST; the 9 Dec run failed; read on 10 Dec 06:59 IST, just before the next run.
    const computed = '2026-12-08T01:30:00Z'
    expect(freshScore(row('a', computed), new Date('2026-12-10T01:29:00Z'))).toBeDefined()
    expect(freshScore(row('a', computed), new Date('2026-12-10T03:30:00Z'))).toBeDefined() // run 2 hours late
    expect(freshScore(row('a', computed), new Date('2026-12-10T03:31:00Z'))).toBeUndefined()
  })

  it('treats a missing row, missing or bad computed_at as unscored', () => {
    expect(freshScore(undefined, NOW)).toBeUndefined()
    expect(freshScore(null, NOW)).toBeUndefined()
    expect(freshScore(row('a', null), NOW)).toBeUndefined()
    expect(freshScore(row('a', 'not a date'), NOW)).toBeUndefined()
  })
})

describe('loadScores', () => {
  it('leaves stale rows out, so the client reads as unscored', async () => {
    const { client } = createFakeSupabase({
      client_scores: [row('fresh', hoursAgo(3)), row('stale', '2026-12-03T06:30:00Z')],
    })
    const scores = await loadScores(client as unknown as Db, ['fresh', 'stale', 'none'], NOW)
    expect([...scores.keys()]).toEqual(['fresh'])
    expect(scores.get('fresh')?.unanswered_count).toBe(2)
  })
})
