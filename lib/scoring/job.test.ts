import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MetricMessage } from '@/lib/metrics'

// Minimal in-memory Supabase for the health score job: select / upsert / delete with in, eq, not-is-null, order, range,
// maybeSingle. `or` is ignored (conversations are empty here). Every write is logged.
type R = Record<string, unknown>
type Call = { table: string; op: 'upsert' | 'delete'; ids: string[] }

const state = vi.hoisted(() => ({
  tables: {} as Record<string, R[]>,
  calls: [] as Call[],
  failUpsert: false,
  messages: {} as Record<string, MetricMessage[]>,
}))

function query(table: string) {
  const filters: ((r: R) => boolean)[] = []
  let op: 'select' | 'upsert' | 'delete' = 'select'
  let upserts: R[] = []
  let from = 0
  let to: number | null = null
  let single = false
  const q = {
    select: () => q,
    in: (col: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[col])), q),
    eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), q),
    not: (col: string) => (filters.push((r) => r[col] != null), q), // only .not(col, 'is', null) is used
    or: () => q,
    order: () => q,
    range: (f: number, t: number) => ((from = f), (to = t), q),
    maybeSingle: () => ((single = true), q),
    upsert: (rows: R[]) => ((op = 'upsert'), (upserts = rows), q),
    delete: () => ((op = 'delete'), q),
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
  }
  function run() {
    const rows = state.tables[table] ?? []
    if (op === 'upsert') {
      state.calls.push({ table, op, ids: upserts.map((r) => String(r.client_id)) })
      if (state.failUpsert && table === 'client_scores') return { data: null, error: { message: 'boom' } }
      return { data: null, error: null }
    }
    const matched = rows.filter((r) => filters.every((f) => f(r)))
    if (op === 'delete') {
      state.calls.push({ table, op, ids: matched.map((r) => String(r.client_id)) })
      state.tables[table] = rows.filter((r) => !matched.includes(r))
      return { data: null, error: null }
    }
    if (single) return { data: matched[0] ?? null, error: null }
    return { data: matched.slice(from, to === null ? undefined : to + 1), error: null }
  }
  return q
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => ({ from: query }) }))
vi.mock('@/lib/env', () => ({ serverEnv: () => ({ APP_TIMEZONE: 'Asia/Kolkata' }) }))
vi.mock('@/lib/metrics/load', () => ({
  loadClientMessagesForMetrics: async (id: string) => {
    if (id === 'boom') throw new Error('read failed')
    return state.messages[id] ?? []
  },
}))

import { runHealthScoreJob } from './job'
import { TEST_CLIENT_IDS } from '@/lib/test-clients'

const NOW = new Date('2026-12-09T06:30:00Z')
const TEST_ID = [...TEST_CLIENT_IDS][0]
const client = (client_id: string, over: R = {}): R => ({
  client_id,
  va_id: 'va1',
  whatsapp_group_id: `g-${client_id}`,
  status: 'Active',
  parent_client_id: null,
  council_enabled: true,
  ...over,
})
const oldScore = (client_id: string): R => ({
  client_id,
  service_score: 90,
  mood_score: 70,
  prev_service: null,
  prev_mood: null,
  computed_at: '2026-12-03T06:30:00Z',
})
const chat = (): MetricMessage[] => [
  { at: new Date(NOW.getTime() - 5 * 3_600_000), direction: 'incoming', body: 'Please share the GST working' },
  { at: new Date(NOW.getTime() - 4 * 3_600_000), direction: 'outgoing', body: 'Sharing now' },
]

type Details = { rows: { client_id: string }[]; notScored: string[]; pruned: string[]; prunedCount: number }
const details = (r: { details?: unknown }) => r.details as Details
const deletes = () => state.calls.filter((c) => c.op === 'delete')

beforeEach(() => {
  state.calls = []
  state.failUpsert = false
  state.tables = {
    score_weights: [],
    settings: [],
    conversations: [],
    clients: [
      client('a'),
      client('quiet'),
      client('sub', { parent_client_id: 'a', council_enabled: false }),
      client('gone', { status: 'Inactive' }),
      client(TEST_ID),
    ],
    client_scores: ['a', 'quiet', 'sub', 'gone', TEST_ID].map(oldScore),
  }
  state.messages = { a: chat(), sub: chat(), gone: chat(), [TEST_ID]: chat() }
})

describe('runHealthScoreJob: not scored', () => {
  it('writes no score for a client with no messages in the window, and skips test clients', async () => {
    const r = await runHealthScoreJob({ write: true, now: NOW })
    expect(details(r).rows.map((c) => c.client_id)).toEqual(['a'])
    expect(details(r).notScored).toEqual(['quiet'])
    const upserts = state.calls.filter((c) => c.op === 'upsert')
    expect(upserts).toEqual([
      { table: 'client_scores', op: 'upsert', ids: ['a'] },
      { table: 'client_score_history', op: 'upsert', ids: ['a'] },
    ])
    expect(r.processed).toBe(2)
    expect(r.written).toBe(1)
  })

  it('skips a test client even when named', async () => {
    const r = await runHealthScoreJob({ write: true, now: NOW, clientIds: [TEST_ID, 'a'] })
    expect(details(r).rows.map((c) => c.client_id)).toEqual(['a'])
  })
})

describe('runHealthScoreJob: prune', () => {
  it('full run in write mode deletes every row it did not score (sub-group, Inactive, test, no messages)', async () => {
    const r = await runHealthScoreJob({ write: true, now: NOW })
    expect(new Set(details(r).pruned)).toEqual(new Set(['quiet', 'sub', 'gone', TEST_ID]))
    expect(details(r).prunedCount).toBe(4)
    expect(state.tables.client_scores.map((s) => s.client_id)).toEqual(['a'])
    expect(r.errors).toEqual([])
  })

  it('dry run only reports what it would prune', async () => {
    const r = await runHealthScoreJob({ write: false, now: NOW })
    expect(new Set(details(r).pruned)).toEqual(new Set(['quiet', 'sub', 'gone', TEST_ID]))
    expect(state.calls).toEqual([])
    expect(state.tables.client_scores).toHaveLength(5)
  })

  it('never prunes when nothing was scored', async () => {
    state.messages = {}
    const r = await runHealthScoreJob({ write: true, now: NOW })
    expect(details(r).rows).toEqual([])
    expect(details(r).pruned).toEqual([])
    expect(deletes()).toEqual([])
    expect(state.tables.client_scores).toHaveLength(5)
    const dry = await runHealthScoreJob({ write: false, now: NOW })
    expect(details(dry).pruned).toEqual([])
  })

  it('never prunes when the upsert fails', async () => {
    state.failUpsert = true
    const r = await runHealthScoreJob({ write: true, now: NOW })
    expect(r.fatal).toBe(true)
    expect(details(r).pruned).toEqual([])
    expect(deletes()).toEqual([])
    expect(state.tables.client_scores).toHaveLength(5)
  })

  it('never prunes on a named run or a pilot-only run', async () => {
    const named = await runHealthScoreJob({ write: true, now: NOW, clientIds: ['a'] })
    expect(details(named).pruned).toEqual([])
    const pilot = await runHealthScoreJob({ write: true, now: NOW, pilotOnly: true })
    expect(details(pilot).pruned).toEqual([])
    expect(deletes()).toEqual([])
    expect(state.tables.client_scores).toHaveLength(5)
  })

  it('keeps the row of a client whose scoring threw', async () => {
    state.tables.clients.push(client('boom'))
    state.tables.client_scores.push(oldScore('boom'))
    const r = await runHealthScoreJob({ write: true, now: NOW })
    expect(r.errors).toEqual(['boom: read failed'])
    expect(details(r).pruned).not.toContain('boom')
    expect(state.tables.client_scores.map((s) => s.client_id).sort()).toEqual(['a', 'boom'])
  })
})
