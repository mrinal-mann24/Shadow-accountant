import 'server-only'
import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { NUDGES_LEDGER_KEY, parseNudgeLedger, serialiseNudgeLedger } from './nudge-ledger'
import { emptyNudgeLedger, type NudgeItem, type NudgeLedger } from './nudge-plan'

// Reads and the ledger write for the nudges job (service role, server only). Reads only the client ids the job passes
// (from settings 'touches_enabled'). Open document asks come from public.follow_ups (written by the follow-ups job);
// this store never writes follow_ups. Never logs item or message text.

export type StoredNudgeLedger = { ledger: NudgeLedger; rev: string | null; exists: boolean; readable: boolean }

export interface NudgeStore {
  /** Open document asks of these clients, with the time of the team message that asked (askedAt). */
  items(clientIds: string[]): Promise<NudgeItem[]>
  ledger(): Promise<StoredNudgeLedger>
  /** Compare-and-swap on the settings row's note, as the touches ledger. Null when another run wrote first. */
  saveLedger(next: NudgeLedger, prev: StoredNudgeLedger): Promise<StoredNudgeLedger | null>
}

/** Open document asks read per run (newest first). Far more than the pilot groups have. */
export const MAX_NUDGE_ITEMS = 500
const CHUNK = 100
const LEDGER_NOTE_PREFIX = 'Nudges ledger, written by the nudges job. Do not edit by hand while it runs. rev'

function chunk<T>(list: T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK))
  return out
}

export function supabaseNudgeStore(db?: SupabaseClient<Database>): NudgeStore {
  const conn = () => db ?? createAdminSupabase()

  return {
    async items(clientIds) {
      if (clientIds.length === 0) return []
      const { data, error } = await conn()
        .from('follow_ups')
        .select('id, client_id, item, source_message_id, created_at')
        .eq('kind', 'document')
        .eq('status', 'open')
        .in('client_id', clientIds)
        .order('created_at', { ascending: false })
        .limit(MAX_NUDGE_ITEMS)
      if (error) throw new Error(`follow_ups: ${error.message}`)
      const rows = data ?? []
      const askedAt = new Map<string, string>()
      for (const part of chunk([...new Set(rows.map((r) => r.source_message_id).filter(Boolean))])) {
        const res = await conn().from('client_messages').select('message_id, message_timestamp').in('message_id', part)
        if (res.error) throw new Error(`client_messages: ${res.error.message}`)
        for (const m of res.data ?? []) if (m.message_timestamp) askedAt.set(m.message_id, m.message_timestamp)
      }
      return rows.map((r) => ({
        followUpId: r.id,
        clientId: r.client_id,
        item: r.item,
        askedAt: askedAt.get(r.source_message_id) ?? r.created_at,
      }))
    },

    async ledger() {
      const { data, error } = await conn().from('settings').select('value, note').eq('key', NUDGES_LEDGER_KEY).maybeSingle()
      if (error) throw new Error(`settings ${NUDGES_LEDGER_KEY}: ${error.message}`)
      if (!data) return { ledger: emptyNudgeLedger(), rev: null, exists: false, readable: true }
      const { ledger, readable } = parseNudgeLedger(data.value)
      return { ledger, rev: data.note, exists: true, readable }
    },

    async saveLedger(next, prev) {
      const value = serialiseNudgeLedger(next)
      const note = `${LEDGER_NOTE_PREFIX} ${new Date().toISOString()} ${randomUUID()}`
      if (!prev.exists) {
        const { error } = await conn().from('settings').insert({ key: NUDGES_LEDGER_KEY, value, note })
        if (error) {
          if ((error as { code?: string }).code === '23505') return null
          throw new Error(`settings ${NUDGES_LEDGER_KEY}: ${error.message}`)
        }
        return { ledger: next, rev: note, exists: true, readable: true }
      }
      const base = conn().from('settings').update({ value, note }).eq('key', NUDGES_LEDGER_KEY)
      const q = prev.rev === null ? base.is('note', null) : base.eq('note', prev.rev)
      const { data, error } = await q.select('key')
      if (error) throw new Error(`settings ${NUDGES_LEDGER_KEY}: ${error.message}`)
      if (!data || data.length !== 1) return null
      return { ledger: next, rev: note, exists: true, readable: true }
    },
  }
}
