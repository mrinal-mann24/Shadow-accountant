import 'server-only'
import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { effectiveDirection, getTeamNumbers, loadTeamNumbers, normalizePhone, TEAM_MEMBERS_SETTING_KEY } from '@/lib/team'
import { emptyLedger, parseEnabled, parseLedger, serialiseLedger } from './ledger'
import { isAutoTouchText } from './templates'
import { TOUCHES_ENABLED_KEY, TOUCHES_LEDGER_KEY, type Ledger, type TouchesEnabled, type TouchMessage } from './types'

// Reads and the ledger write for the touches job (service role, server only). Every read is scoped to the client ids
// in settings 'touches_enabled'. The job talks to TouchesStore so it is tested with an in-memory fake.
// Never logs phone numbers or message text. Spec: specs/touches-v1.md.

export type TouchClient = { clientId: string; clientName: string; vaId: string | null; whatsappGroupId: string | null }

/**
 * The ledger as read. `rev` is the compare-and-swap token (the settings row's note, see saveLedger). `readable` is
 * false when the stored value is not empty but could not be read whole (bad JSON or a dropped entry): the job must
 * not write then, or asks in the lost entries could get a second touch.
 */
export type StoredLedger = { ledger: Ledger; rev: string | null; exists: boolean; readable: boolean }

export interface TouchesStore {
  /** settings 'touches_enabled', or null when missing or bad (no client is enabled). */
  enabled(): Promise<TouchesEnabled | null>
  clients(clientIds: string[]): Promise<TouchClient[]>
  /** Messages of these clients' groups with message_timestamp >= since, oldest first. */
  messages(clientIds: string[], since: string, o?: { warn?: (line: string) => void }): Promise<TouchMessage[]>
  ledger(): Promise<StoredLedger>
  /**
   * Compare-and-swap: writes `next` only if the row is unchanged since `prev` was read (inserts it when it did not
   * exist). Returns the new state, or null when another run changed the row first (lost race: write nothing more).
   */
  saveLedger(next: Ledger, prev: StoredLedger): Promise<StoredLedger | null>
  /** The senior's office number for this va_id (settings team_members.office_numbers): digits with 91, or null. */
  officeNumber(vaId: string | null): Promise<string | null>
}

/** Most messages read per run (newest first). A run hitting it warns: older ones in the window are left out. */
export const MAX_MESSAGE_ROWS = 1000
const MESSAGE_COLUMNS = 'message_id, client_id, message_timestamp, created_at, body, message_type, sender_phone, direction'
const LEDGER_NOTE_PREFIX = 'Touches ledger, written by the touches job. Do not edit by hand while it runs. rev'

type MessageRow = {
  message_id: string
  client_id: string | null
  message_timestamp: string | null
  created_at: string | null
  body: string | null
  message_type: string | null
  sender_phone: string | null
  direction: string | null
}

/** One client_messages row as the touches job sees it. Null when it has no client id. */
export function toTouchMessage(row: MessageRow, team: Set<string>): TouchMessage | null {
  if (!row.client_id) return null
  const body = row.body ?? ''
  const outgoing = effectiveDirection({ sender_phone: row.sender_phone, direction: row.direction }, team) === 'outgoing'
  const from: TouchMessage['from'] = isAutoTouchText(body) ? 'touch' : outgoing ? 'team' : 'client'
  return {
    id: row.message_id,
    clientId: row.client_id,
    at: row.message_timestamp ?? row.created_at ?? '',
    body,
    messageType: row.message_type,
    from,
    outgoing,
  }
}

/**
 * The office number for a Senior Accountant from settings 'team_members' ({ office_numbers: [{ number,
 * senior_va_id }] }), as digits with country code 91 (Periskope x-phone). Null when missing or unreadable.
 */
export function officeNumberFor(value: string | null | undefined, vaId: string | null): string | null {
  if (!value || !vaId) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return null
  }
  const list = (parsed as { office_numbers?: unknown } | null)?.office_numbers
  if (!Array.isArray(list)) return null
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    if (typeof r.senior_va_id !== 'string' || r.senior_va_id.trim() !== vaId) continue
    const digits = normalizePhone(typeof r.number === 'string' ? r.number : typeof r.number === 'number' ? String(r.number) : null)
    if (digits) return `91${digits}`
  }
  return null
}

/** True when the stored value is empty, or every stored entry survived parsing. */
export function ledgerReadable(raw: string | null | undefined, parsed: Ledger): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return true
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return false
  }
  const asks = (json as { version?: unknown; asks?: unknown } | null)?.asks
  if ((json as { version?: unknown } | null)?.version !== 1 || !asks || typeof asks !== 'object' || Array.isArray(asks)) return false
  return Object.keys(asks).length === Object.keys(parsed.asks).length
}

export function supabaseTouchesStore(
  db?: SupabaseClient<Database>,
  deps: { teamNumbers?: () => Promise<Set<string>> } = {},
): TouchesStore {
  const conn = () => db ?? createAdminSupabase()
  const teamNumbers = deps.teamNumbers ?? (db ? () => loadTeamNumbers(db) : getTeamNumbers)

  async function setting(key: string): Promise<{ value: string; note: string | null } | null> {
    const { data, error } = await conn().from('settings').select('value, note').eq('key', key).maybeSingle()
    if (error) throw new Error(`settings ${key}: ${error.message}`)
    return data ? { value: data.value, note: data.note } : null
  }

  return {
    async enabled() {
      const row = await setting(TOUCHES_ENABLED_KEY)
      return parseEnabled(row?.value ?? null)
    },

    async clients(clientIds) {
      if (clientIds.length === 0) return []
      const { data, error } = await conn()
        .from('clients')
        .select('client_id, client_name, va_id, whatsapp_group_id')
        .in('client_id', clientIds)
      if (error) throw new Error(`clients: ${error.message}`)
      return (data ?? []).map((c) => ({
        clientId: c.client_id,
        clientName: c.client_name,
        vaId: c.va_id,
        whatsappGroupId: c.whatsapp_group_id,
      }))
    },

    async messages(clientIds, since, o = {}) {
      if (clientIds.length === 0) return []
      const [team, res] = await Promise.all([
        teamNumbers(),
        conn()
          .from('client_messages')
          .select(MESSAGE_COLUMNS)
          .in('client_id', clientIds)
          .gte('message_timestamp', since)
          .order('message_timestamp', { ascending: false })
          .limit(MAX_MESSAGE_ROWS),
      ])
      if (res.error) throw new Error(`client_messages: ${res.error.message}`)
      const rows = (res.data ?? []) as MessageRow[]
      if (rows.length >= MAX_MESSAGE_ROWS) o.warn?.(`client_messages: read the newest ${MAX_MESSAGE_ROWS} rows only`)
      return rows
        .reverse()
        .map((r) => toTouchMessage(r, team))
        .filter((m): m is TouchMessage => m !== null)
    },

    async ledger() {
      const row = await setting(TOUCHES_LEDGER_KEY)
      if (!row) return { ledger: emptyLedger(), rev: null, exists: false, readable: true }
      const ledger = parseLedger(row.value)
      return { ledger, rev: row.note, exists: true, readable: ledgerReadable(row.value, ledger) }
    },

    // The token is the row's note, not the value: the value grows with the ledger (14 days of entries), and a filter
    // on it would put the whole JSON in the request URL. Every write sets a new note, so "note unchanged" means
    // "nobody wrote since we read".
    async saveLedger(next, prev) {
      const value = serialiseLedger(next)
      const note = `${LEDGER_NOTE_PREFIX} ${new Date().toISOString()} ${randomUUID()}`
      if (!prev.exists) {
        const { error } = await conn().from('settings').insert({ key: TOUCHES_LEDGER_KEY, value, note })
        if (error) {
          if ((error as { code?: string }).code === '23505') return null
          throw new Error(`settings ${TOUCHES_LEDGER_KEY}: ${error.message}`)
        }
        return { ledger: next, rev: note, exists: true, readable: true }
      }
      const base = conn().from('settings').update({ value, note }).eq('key', TOUCHES_LEDGER_KEY)
      const q = prev.rev === null ? base.is('note', null) : base.eq('note', prev.rev)
      const { data, error } = await q.select('key')
      if (error) throw new Error(`settings ${TOUCHES_LEDGER_KEY}: ${error.message}`)
      if (!data || data.length !== 1) return null
      return { ledger: next, rev: note, exists: true, readable: true }
    },

    async officeNumber(vaId) {
      if (!vaId) return null
      const row = await setting(TEAM_MEMBERS_SETTING_KEY)
      return officeNumberFor(row?.value ?? null, vaId)
    },
  }
}
