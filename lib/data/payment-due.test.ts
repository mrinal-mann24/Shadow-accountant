// The Payment column is for every role: each one sees payment for exactly the clients it can see. Fixtures are made up.
import { describe, expect, it, vi } from 'vitest'
import type { AppUser } from '@/lib/auth/types'
import { createFakeSupabase } from './testing/fake-supabase'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminSupabase: () => state.db }))
// No HubSpot token: the column falls back to renewal_jobs alone.
vi.mock('@/lib/env', () => ({ serverEnv: () => ({ HUBSPOT_ACCESS_TOKEN: undefined }) }))

import { getPaymentDue } from './payment-due'

const NOW = new Date('2026-12-07T06:00:00Z')
const clients = [
  { id: 'c1', vaId: 'va1', hubspotDealId: 'd1' },
  { id: 'c2', vaId: 'va2', hubspotDealId: 'd2' },
]
const unpaid = (deal: string, period: string) => ({ hubspot_deal_id: deal, billing_period: period, paid_at: null, payment_date: null })

const base = { email: 'x@example.com', name: 'X', vaId: null }
const users: Record<string, AppUser> = {
  admin: { ...base, id: 'u1', role: 'admin' },
  engineer: { ...base, id: 'u2', role: 'engineer' },
  senior: { ...base, id: 'u3', role: 'senior_accountant', vaId: 'va1' },
  intern: { ...base, id: 'u4', role: 'intern', clientIds: ['c2'] },
}

describe('getPaymentDue for every role', () => {
  state.db = createFakeSupabase({ renewal_jobs: [unpaid('d1', '2026-12-01'), unpaid('d2', '2026-11-01')] }).client

  it.each([
    ['admin', ['c1', 'c2']],
    ['engineer', ['c1', 'c2']],
    ['senior', ['c1']],
    ['intern', ['c2']],
  ])('%s gets payment for its own clients', async (who, ids) => {
    const out = await getPaymentDue(users[who], clients, NOW)
    expect([...out.keys()].sort()).toEqual(ids)
  })

  it('gives the right days due', async () => {
    const out = await getPaymentDue(users.intern, clients, NOW)
    expect(out.get('c2')).toEqual({ state: 'due', since: '2026-11-01', days: 36, quoted: true })
  })
})
