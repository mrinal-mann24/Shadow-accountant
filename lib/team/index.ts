import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminSupabase } from '@/lib/supabase/admin'
import type { Database } from '@/lib/db/types'
import { parseTeamNumbers } from './phone'
import { parseInterns, TEAM_MEMBERS_SETTING_KEY, type InternRecord } from './members'

export { normalizePhone, parseTeamNumbers, effectiveDirection, type Direction } from './phone'
export { parseInterns, findInternByEmail, TEAM_MEMBERS_SETTING_KEY, type InternRecord } from './members'

export const TEAM_NUMBERS_SETTING_KEY = 'team_whatsapp_numbers'

// Short-lived memo: one lookup serves every call in a request (and in a batch job), and a change to the
// settings row is picked up within a minute. React cache() is not used because it does not memoise
// inside route handlers, which is where the jobs run.
const TTL_MS = 60_000
let memo: { at: number; value: Promise<Set<string>> } | null = null

export async function loadTeamNumbers(db: SupabaseClient<Database>): Promise<Set<string>> {
  const [vas, setting] = await Promise.all([
    db.from('vas').select('whatsapp_number'),
    db.from('settings').select('value').eq('key', TEAM_NUMBERS_SETTING_KEY).maybeSingle(),
  ])
  if (vas.error) throw new Error(`getTeamNumbers: vas: ${vas.error.message}`)
  if (setting.error) throw new Error(`getTeamNumbers: settings: ${setting.error.message}`)
  return parseTeamNumbers(
    (vas.data ?? []).map((v) => v.whatsapp_number),
    setting.data?.value ?? null,
  )
}

/** vas.whatsapp_number + settings 'team_whatsapp_numbers', normalised (last 10 digits). Cached for 60 s. */
export async function getTeamNumbers(): Promise<Set<string>> {
  const now = Date.now()
  if (memo && now - memo.at < TTL_MS) return memo.value
  const value = loadTeamNumbers(createAdminSupabase())
  memo = { at: now, value }
  value.catch(() => {
    if (memo?.value === value) memo = null
  })
  return value
}

/** Test helper: forget the cached team numbers. */
export function clearTeamNumbersCache(): void {
  memo = null
}

/** Interns from settings 'team_members' (empty when the row is missing or unreadable JSON). */
export async function loadInterns(db: SupabaseClient<Database>): Promise<InternRecord[]> {
  const { data, error } = await db.from('settings').select('value').eq('key', TEAM_MEMBERS_SETTING_KEY).maybeSingle()
  if (error) throw new Error(`loadInterns: ${error.message}`)
  return parseInterns(data?.value ?? null)
}

/**
 * The clients themselves plus their sub-groups (clients whose parent_client_id is one of them), sorted. Ids that are
 * not existing clients are dropped, so a stale entry in team_members grants nothing.
 */
export async function expandClientFamily(db: SupabaseClient<Database>, clientIds: readonly string[]): Promise<string[]> {
  if (clientIds.length === 0) return []
  const ids = [...clientIds]
  const [own, subs] = await Promise.all([
    db.from('clients').select('client_id').in('client_id', ids),
    db.from('clients').select('client_id').in('parent_client_id', ids),
  ])
  if (own.error) throw new Error(`expandClientFamily: ${own.error.message}`)
  if (subs.error) throw new Error(`expandClientFamily: sub-groups: ${subs.error.message}`)
  return [...new Set([...(own.data ?? []), ...(subs.data ?? [])].map((r) => r.client_id))].sort()
}
