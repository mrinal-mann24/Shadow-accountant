import 'server-only'
import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { effectiveDirection, getTeamNumbers } from '@/lib/team'
import { supabaseTouchesStore } from '@/lib/touches/store'
import { normaliseTouchText } from '@/lib/touches/templates'
import {
  CLIENT_MESSAGES_ENABLED_KEY,
  CLIENT_MESSAGES_KEY,
  emptyLedger,
  parseEnabled,
  parseLedger,
  type Change,
  type ClientMessageLedger,
  type Enabled,
} from './ledger'

// Reads and the one write (settings row 'client_messages') for client messages. Service role, server only. It has no
// user: lib/data/client-messages.ts checks access, and the job sends only what was approved. Never logs text or numbers.

export type MessageClient = { id: string; name: string; vaId: string | null; groupId: string | null; groupName: string | null; active: boolean }

/** `rev` is the settings row's note: "note unchanged" means nobody saved since it was read (as in lib/touches/store). */
export type StoredMessages = { ledger: ClientMessageLedger; rev: string | null; exists: boolean }

export interface ClientMessageStore {
  enabled(): Promise<Enabled>
  /** null: the stored record cannot be read whole. Then nothing may be saved or sent. */
  read(): Promise<StoredMessages | null>
  /** False when someone else saved first. */
  save(next: ClientMessageLedger, prev: StoredMessages): Promise<boolean>
  client(id: string): Promise<MessageClient | null>
  officeNumber(vaId: string | null): Promise<string | null>
  /** How often this text is in the client's group from a team number (or `sentFrom`), sent at or after `since`. */
  countInGroup(clientId: string, text: string, since: string, sentFrom?: string): Promise<number>
}

const NOTE = 'Client messages written in Teams (specs/client-messages.md). Do not edit by hand. rev'

const last10 = (phone: string | null | undefined) => (phone ?? '').replace(/\D/g, '').slice(-10)

export function supabaseClientMessageStore(
  db?: SupabaseClient<Database>,
  deps: { teamNumbers?: () => Promise<Set<string>> } = {},
): ClientMessageStore {
  const conn = () => db ?? createAdminSupabase()

  async function setting(key: string) {
    const { data, error } = await conn().from('settings').select('value, note').eq('key', key).maybeSingle()
    if (error) throw new Error(`settings ${key}: ${error.message}`)
    return data
  }

  return {
    async enabled() {
      return parseEnabled((await setting(CLIENT_MESSAGES_ENABLED_KEY))?.value)
    },

    async read() {
      const row = await setting(CLIENT_MESSAGES_KEY)
      if (!row) return { ledger: emptyLedger(), rev: null, exists: false }
      const ledger = parseLedger(row.value)
      return ledger ? { ledger, rev: row.note, exists: true } : null
    },

    async save(next, prev) {
      const value = JSON.stringify(next)
      const note = `${NOTE} ${new Date().toISOString()} ${randomUUID()}`
      if (!prev.exists) {
        const { error } = await conn().from('settings').insert({ key: CLIENT_MESSAGES_KEY, value, note })
        if (!error) return true
        if ((error as { code?: string }).code === '23505') return false
        throw new Error(`settings ${CLIENT_MESSAGES_KEY}: ${error.message}`)
      }
      const base = conn().from('settings').update({ value, note }).eq('key', CLIENT_MESSAGES_KEY)
      const { data, error } = await (prev.rev === null ? base.is('note', null) : base.eq('note', prev.rev)).select('key')
      if (error) throw new Error(`settings ${CLIENT_MESSAGES_KEY}: ${error.message}`)
      return data?.length === 1
    },

    async client(id) {
      const { data, error } = await conn()
        .from('clients')
        .select('client_id, client_name, va_id, whatsapp_group_id, whatsapp_group_name, status')
        .eq('client_id', id)
        .maybeSingle()
      if (error) throw new Error(`clients: ${error.message}`)
      if (!data) return null
      return {
        id: data.client_id,
        name: data.client_name,
        vaId: data.va_id,
        groupId: data.whatsapp_group_id,
        groupName: data.whatsapp_group_name,
        active: (data.status ?? '').trim().toLowerCase() !== 'inactive',
      }
    },

    officeNumber: (vaId) => supabaseTouchesStore(db).officeNumber(vaId),

    // The stored direction alone is not enough: now and then one of our own messages is saved as incoming.
    async countInGroup(clientId, text, since, sentFrom) {
      const { data, error } = await conn()
        .from('client_messages')
        .select('body, direction, sender_phone')
        .eq('client_id', clientId)
        .gte('message_timestamp', since)
        .order('message_timestamp', { ascending: true })
        .limit(200)
      if (error) throw new Error(`client_messages: ${error.message}`)
      const want = normaliseTouchText(text)
      const found = (data ?? []).filter((m) => normaliseTouchText(m.body ?? '') === want)
      if (found.length === 0) return 0
      const team = await (deps.teamNumbers ?? getTeamNumbers)()
      return found.filter((m) => effectiveDirection(m, team) === 'outgoing' || (!!sentFrom && last10(m.sender_phone) === last10(sentFrom))).length
    },
  }
}

export const NOT_SAVED = 'This could not be saved right now. Please try again.'
/** The job and other people write the same row, so a save can lose the race a few times. */
const SAVE_ATTEMPTS = 6

/**
 * Reads the record, applies one change and saves it, reading again when someone else saved first. Returns the new record,
 * or null when the change is not allowed from the current state. Throws Error(NOT_SAVED) when it could not be saved.
 */
export async function changeMessages(store: Pick<ClientMessageStore, 'read' | 'save'>, change: Change): Promise<ClientMessageLedger | null> {
  for (let i = 0; i < SAVE_ATTEMPTS; i++) {
    const stored = await store.read()
    if (!stored) throw new Error(NOT_SAVED)
    const next = change(stored.ledger)
    if (!next) return null
    if (await store.save(next, stored)) return next
  }
  throw new Error(NOT_SAVED)
}
