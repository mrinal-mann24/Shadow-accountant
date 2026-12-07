import 'server-only'
import type { AppUser } from '@/lib/auth/types'
import { serverEnv } from '@/lib/env'
import { todayIst } from '@/lib/gtm/logic'
import { createHubspotClient } from '@/lib/hubspot/client'
import { paymentDueOf, type PaymentDue, type RenewalRow } from '@/lib/payments/due'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { chunk } from './paginate'
import { inScope, scopeIsEmpty, scopeOf } from './scope'
import type { ClientListItem } from './types'

const NEXT_RENEWAL = 'next_renewal_date'
const CACHE_MS = 10 * 60 * 1000
let cache: { at: number; dates: Map<string, string | null> } = { at: 0, dates: new Map() }

/**
 * Next Renewal Date per deal id, read from HubSpot (read only) and kept for 10 minutes. Returns null when HubSpot is
 * not set up or the read fails, so the screen falls back to renewal_jobs alone instead of breaking.
 */
async function nextRenewalDates(dealIds: string[], now: number): Promise<Map<string, string | null> | null> {
  const missing = dealIds.filter((id) => now - cache.at > CACHE_MS || !cache.dates.has(id))
  if (!missing.length) return cache.dates
  const token = serverEnv().HUBSPOT_ACCESS_TOKEN
  if (!token) return null
  try {
    const deals = await createHubspotClient({ token, maxRetries: 1 }).batchReadDeals(missing, [NEXT_RENEWAL])
    const fresh = now - cache.at > CACHE_MS ? new Map<string, string | null>() : new Map(cache.dates)
    for (const id of missing) fresh.set(id, null)
    for (const d of deals) fresh.set(d.id, d.properties[NEXT_RENEWAL] ?? null)
    cache = { at: now - cache.at > CACHE_MS ? now : cache.at, dates: fresh }
    return fresh
  } catch (e) {
    console.error('[payment-due] HubSpot Next Renewal Date not read', e)
    return null
  }
}

/**
 * Payment due per client, keyed by client id, from renewal_jobs (Supabase) and the HubSpot Next Renewal Date, both
 * read only. Takes clients already listed for this user (listClients) and keeps only those inside the user's scope.
 * Clients with no HubSpot deal are left out.
 */
export async function getPaymentDue(
  user: AppUser,
  clients: readonly Pick<ClientListItem, 'id' | 'vaId' | 'hubspotDealId'>[],
  now: Date = new Date(),
): Promise<Map<string, PaymentDue>> {
  const out = new Map<string, PaymentDue>()
  const scope = scopeOf(user)
  if (scopeIsEmpty(scope)) return out
  const byDeal = new Map<string, string[]>()
  for (const c of clients) {
    const deal = (c.hubspotDealId ?? '').trim()
    if (!deal || !inScope(scope, { client_id: c.id, va_id: c.vaId })) continue
    byDeal.set(deal, [...(byDeal.get(deal) ?? []), c.id])
  }
  if (!byDeal.size) return out
  const dealIds = [...byDeal.keys()]

  const db = createAdminSupabase()
  const readRows = async () => {
    const rows: (RenewalRow & { hubspot_deal_id: string })[] = []
    for (const ids of chunk(dealIds)) {
      const { data, error } = await db
        .from('renewal_jobs')
        .select('hubspot_deal_id, billing_period, paid_at, payment_date')
        .in('hubspot_deal_id', ids)
      if (error) throw new Error(`getPaymentDue: ${error.message}`)
      rows.push(...(data ?? []))
    }
    return rows
  }
  const [rows, dates] = await Promise.all([readRows(), nextRenewalDates(dealIds, now.getTime())])

  const today = todayIst(now.getTime())
  for (const [deal, clientIds] of byDeal) {
    const due = paymentDueOf(
      rows.filter((r) => r.hubspot_deal_id === deal),
      today,
      dates ? (dates.get(deal) ?? null) : undefined,
      dates !== null,
    )
    if (due) for (const id of clientIds) out.set(id, due)
  }
  return out
}
