import 'server-only'
import { randomUUID } from 'node:crypto'
import type { AppUser } from '@/lib/auth/types'
import { ForbiddenError } from '@/lib/auth/roles'
import { maskCredentials } from '@/lib/ai/redact'
import {
  applyScopeChange,
  parseStoredScope,
  ScopeConflictError,
  ScopeInputError,
  scopeSettingKey,
  serializeScope,
  type ScopeChange,
  type StoredScope,
} from '@/lib/client-scope/logic'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { assertCanMutate, canAccessClient, isInvalidInput, type Db } from './scope'

// The client's written scope and its sign-off (rules in lib/client-scope/logic.ts). One settings row per client,
// written with a compare-and-swap on the row's note, so two people saving at once never overwrite each other.
// Who may change it: the client's senior accountant, Admin and Engineer (not interns, not while viewing as someone).

export const SCOPE_EDIT_ROLES = ['senior_accountant', 'admin', 'engineer'] as const

type Row = { value: string; note: string | null } | null

async function readRow(db: Db, clientId: string): Promise<Row> {
  const { data, error } = await db.from('settings').select('value, note').eq('key', scopeSettingKey(clientId)).maybeSingle()
  if (error) throw new Error(`client scope read: ${error.message}`)
  return data ? { value: data.value, note: data.note } : null
}

/** The client's scope, or null when the client is outside the user's scope. Throws when the stored value is unreadable. */
export async function getClientScope(user: AppUser, clientId: string): Promise<StoredScope | null> {
  const db = createAdminSupabase()
  if (!(await canAccessClient(db, user, clientId))) return null
  return parseStoredScope((await readRow(db, clientId))?.value)
}

async function meetingBelongsTo(db: Db, meetingId: string, clientId: string): Promise<boolean> {
  const { data, error } = await db.from('va_meeting_transcripts').select('id, client_id').eq('id', meetingId).maybeSingle()
  if (error) {
    if (isInvalidInput(error)) return false
    throw new Error(`client scope meeting: ${error.message}`)
  }
  return !!data && data.client_id === clientId
}

/**
 * Applies one change (save text, mark shared, mark signed off) made on `expectedVersion`. Throws ViewAsReadOnlyError,
 * ForbiddenError, ScopeConflictError (someone changed it first) or ScopeInputError (a message to show as it is).
 * Credentials in the text or note are masked before storing (CLAUDE.md: never store client passwords).
 */
export async function changeClientScope(
  user: AppUser,
  clientId: string,
  change: ScopeChange,
  expectedVersion: number,
  now: Date = new Date(),
): Promise<StoredScope> {
  assertCanMutate(user, [...SCOPE_EDIT_ROLES])
  const db = createAdminSupabase()
  if (!(await canAccessClient(db, user, clientId))) throw new ForbiddenError()

  let masked: ScopeChange = change
  if (change.kind === 'save') {
    if (change.sourceMeetingId && !(await meetingBelongsTo(db, change.sourceMeetingId, clientId))) {
      throw new ScopeInputError('That meeting is not one of this client’s meetings.')
    }
    masked = { ...change, text: maskCredentials(change.text) }
  } else if (change.kind === 'signed_off' && change.note) {
    masked = { ...change, note: maskCredentials(change.note) }
  }

  const row = await readRow(db, clientId)
  const prev = parseStoredScope(row?.value)
  const next = applyScopeChange(prev, masked, expectedVersion, user.name, now.toISOString())
  if (next === prev) return prev

  const key = scopeSettingKey(clientId)
  const value = serializeScope(next)
  const note = `Client scope, written from Shadow. Do not edit by hand. rev ${now.toISOString()} ${randomUUID()}`
  if (!row) {
    const { error } = await db.from('settings').insert({ key, value, note })
    if (error) {
      if ((error as { code?: string }).code === '23505') throw new ScopeConflictError()
      throw new Error(`client scope insert: ${error.message}`)
    }
    return next
  }
  const base = db.from('settings').update({ value, note }).eq('key', key)
  const { data, error } = await (row.note === null ? base.is('note', null) : base.eq('note', row.note)).select('key')
  if (error) throw new Error(`client scope update: ${error.message}`)
  if (!data || data.length !== 1) throw new ScopeConflictError()
  return next
}
