import 'server-only'
import { randomUUID } from 'node:crypto'
import type { AppUser } from '@/lib/auth/types'
import { ForbiddenError } from '@/lib/auth/roles'
import { todayIst } from '@/lib/gtm/logic'
import {
  applyLinkChange,
  duplicateOf,
  LINKS_SETTING_KEY,
  LinkInputError,
  OPS_DEAL_STAGE,
  parseLinkStore,
  serializeLinkStore,
  type LinkChange,
  type LinkStore,
  type OpsClient,
  type OpsLinkData,
} from '@/lib/gtm/ops-link'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { loadScores } from './clients'
import { fetchAll } from './paginate'
import { assertCanMutate, isInvalidInput, type Db } from './scope'

// Shadow GTM to Shadow Ops (spec: specs/gtm-ops-link.md). Admin and Engineer only, never while viewing as someone
// (same rule as lib/gtm/guard.ts canUseGtm). The links live in one settings row (key gtm_ops_links), written with a
// compare-and-swap on the row's note; a lost race is retried on the fresh value, because every change is small and
// idempotent. Creating a client inserts one row into `clients` the way the team adds one by hand today.

export const GTM_OPS_ROLES = ['admin', 'engineer'] as const
const MAX_TRIES = 3
const MAX_NAME = 120

function requireGtmUser(user: AppUser): void {
  if (user.viewingAs || !(GTM_OPS_ROLES as readonly string[]).includes(user.role)) throw new ForbiddenError()
}

type Row = { value: string; note: string | null } | null

async function readRow(db: Db): Promise<Row> {
  const { data, error } = await db.from('settings').select('value, note').eq('key', LINKS_SETTING_KEY).maybeSingle()
  if (error) throw new Error(`gtm links read: ${error.message}`)
  return data ? { value: data.value, note: data.note } : null
}

/** Saves `next` over `row`. False when someone else wrote first. */
async function writeRow(db: Db, row: Row, next: LinkStore, now: Date): Promise<boolean> {
  const value = serializeLinkStore(next)
  const note = `Shadow GTM to Ops links, written from Shadow. Do not edit by hand. rev ${now.toISOString()} ${randomUUID()}`
  if (!row) {
    const { error } = await db.from('settings').insert({ key: LINKS_SETTING_KEY, value, note })
    if (!error) return true
    if ((error as { code?: string }).code === '23505') return false
    throw new Error(`gtm links insert: ${error.message}`)
  }
  const base = db.from('settings').update({ value, note }).eq('key', LINKS_SETTING_KEY)
  const { data, error } = await (row.note === null ? base.is('note', null) : base.eq('note', row.note)).select('key')
  if (error) throw new Error(`gtm links update: ${error.message}`)
  return !!data && data.length === 1
}

type ClientRow = {
  client_id: string
  client_name: string
  created_at: string | null
  onboarding_date: string | null
  status: string | null
  va_id: string | null
  whatsapp_group_id: string | null
  hubspot_deal_id: string | null
  parent_client_id: string | null
}

async function loadClientRows(db: Db): Promise<ClientRow[]> {
  return fetchAll('gtm ops clients', (from, to) =>
    db
      .from('clients')
      .select('client_id, client_name, created_at, onboarding_date, status, va_id, whatsapp_group_id, hubspot_deal_id, parent_client_id')
      .order('client_id')
      .range(from, to),
  ) as Promise<ClientRow[]>
}

async function clientExists(db: Db, clientId: string): Promise<boolean> {
  const { data, error } = await db.from('clients').select('client_id').eq('client_id', clientId).maybeSingle()
  if (error) {
    if (isInvalidInput(error)) return false
    throw new Error(`gtm ops client: ${error.message}`)
  }
  return !!data
}

/** Everything GTM shows about Ops: all clients (name, accountant, group, scores), active accountants and the links. */
export async function getOpsLinkData(user: AppUser): Promise<OpsLinkData> {
  requireGtmUser(user)
  const db = createAdminSupabase()
  const [rows, vasRes, row] = await Promise.all([loadClientRows(db), db.from('vas').select('va_id, va_name, status'), readRow(db)])
  if (vasRes.error) throw new Error(`gtm ops vas: ${vasRes.error.message}`)
  const vas = vasRes.data ?? []
  const vaName = new Map(vas.map((v) => [v.va_id, v.va_name]))
  const scores = await loadScores(db, rows.map((r) => r.client_id))
  const clients: OpsClient[] = rows.map((r) => {
    const s = scores.get(r.client_id)
    return {
      id: r.client_id,
      name: r.client_name,
      createdAt: r.created_at,
      onboardingDate: r.onboarding_date,
      status: r.status,
      vaName: r.va_id ? (vaName.get(r.va_id) ?? null) : null,
      hasGroup: !!r.whatsapp_group_id,
      hasParent: !!r.parent_client_id,
      fromHubspot: !!r.hubspot_deal_id,
      serviceScore: s?.service_score ?? null,
      moodScore: s?.mood_score ?? null,
      scoredAt: s?.computed_at ?? null,
    }
  })
  return {
    clients,
    vas: vas
      .filter((v) => String(v.status ?? '').toLowerCase() === 'active')
      .map((v) => ({ id: v.va_id, name: v.va_name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    store: parseLinkStore(row?.value),
  }
}

/** The saved links alone (no client reads). */
export async function getOpsLinks(user: AppUser): Promise<LinkStore> {
  requireGtmUser(user)
  return parseLinkStore((await readRow(createAdminSupabase()))?.value)
}

/** Name and accountant of one Ops client, for the Sheet line. Null when it does not exist. */
export async function getOpsClientSummary(user: AppUser, clientId: string): Promise<{ name: string; vaName: string | null } | null> {
  requireGtmUser(user)
  const db = createAdminSupabase()
  const { data, error } = await db.from('clients').select('client_name, va_id').eq('client_id', clientId).maybeSingle()
  if (error) {
    if (isInvalidInput(error)) return null
    throw new Error(`gtm ops client: ${error.message}`)
  }
  if (!data) return null
  if (!data.va_id) return { name: data.client_name, vaName: null }
  const va = await db.from('vas').select('va_name').eq('va_id', data.va_id).maybeSingle()
  if (va.error && !isInvalidInput(va.error)) throw new Error(`gtm ops va: ${va.error.message}`)
  return { name: data.client_name, vaName: va.data?.va_name ?? null }
}

/**
 * Link, unlink, mark "Not a GTM lead", or note that the Sheet line was written. Throws ViewAsReadOnlyError,
 * ForbiddenError or LinkInputError (a message to show as it is). Returns the saved links.
 */
export async function changeOpsLink(user: AppUser, change: LinkChange, now: Date = new Date()): Promise<LinkStore> {
  assertCanMutate(user, [...GTM_OPS_ROLES])
  requireGtmUser(user)
  const db = createAdminSupabase()
  if ((change.kind === 'link' || change.kind === 'not_gtm') && !(await clientExists(db, change.clientId))) {
    throw new LinkInputError('That client is not in Shadow Ops.')
  }
  for (let i = 0; i < MAX_TRIES; i++) {
    const row = await readRow(db)
    const prev = parseLinkStore(row?.value)
    const next = applyLinkChange(prev, change, user.email, now.toISOString())
    if (next === prev) return prev
    if (await writeRow(db, row, next, now)) return next
  }
  throw new LinkInputError('Someone else changed the links just now. Please try again.')
}

/** dealStage: the lead's GTM status (any stage may be set up in Ops; Pilot when blank). */
export type NewOpsClient = { name: string; vaId: string; city: string | null; lead: string; dealStage?: string }
export type CreatedOpsClient = { clientId: string; clientName: string; vaName: string; linked: boolean }

/**
 * Creates the Ops client for a GTM lead and links it. Refuses a name Ops already has (same rule as the HubSpot sync),
 * so a stale page or two Admins cannot make a twin. If the link save fails after the insert, the client stays and
 * `linked` is false: it then shows under "New in Ops" with the lead as its top match.
 */
export async function createOpsClient(user: AppUser, input: NewOpsClient, now: Date = new Date()): Promise<CreatedOpsClient> {
  assertCanMutate(user, [...GTM_OPS_ROLES])
  requireGtmUser(user)
  const name = input.name.replace(/\s+/g, ' ').trim()
  const lead = input.lead.trim()
  const city = input.city?.replace(/\s+/g, ' ').trim() || null
  if (name.length < 2) throw new LinkInputError('Write the client name.')
  if (name.length > MAX_NAME) throw new LinkInputError(`Keep the client name under ${MAX_NAME} characters.`)
  if (!lead) throw new LinkInputError('Pick a lead.')
  if (city && city.length > 60) throw new LinkInputError('Keep the city under 60 characters.')

  const db = createAdminSupabase()
  const va = await db.from('vas').select('va_id, va_name, status').eq('va_id', input.vaId).maybeSingle()
  if (va.error && !isInvalidInput(va.error)) throw new Error(`gtm ops va: ${va.error.message}`)
  if (!va.data || String(va.data.status ?? '').toLowerCase() !== 'active') throw new LinkInputError('Pick an active accountant.')

  const rows = await loadClientRows(db)
  const dup = duplicateOf(name, rows.map((r) => ({ id: r.client_id, name: r.client_name })))
  if (dup) throw new LinkInputError(`Ops already has ${dup.name}: link it instead.`)

  const clientId = randomUUID()
  const { error } = await db.from('clients').insert({
    client_id: clientId,
    client_name: name,
    va_id: va.data.va_id,
    city,
    status: 'Active',
    deal_stage: input.dealStage?.trim().slice(0, 60) || OPS_DEAL_STAGE,
    onboarding_date: todayIst(now.getTime()),
  })
  if (error) throw new Error(`gtm ops create client: ${error.message}`)

  let linked = true
  try {
    await changeOpsLink(user, { kind: 'link', clientId, lead, how: 'created' }, now)
  } catch (e) {
    console.error('[gtm-ops] client created but the link was not saved', clientId, e)
    linked = false
  }
  return { clientId, clientName: name, vaName: va.data.va_name, linked }
}

/** Periskope group id as stored in `clients` (digits, optionally "-digits"; no "@g.us"). Null when not valid. */
export function normaliseGroupId(raw: string): string | null {
  const id = raw.trim().replace(/@g\.us$/i, '')
  return /^\d{8,25}(-\d{6,15})?$/.test(id) ? id : null
}

/**
 * Sets the WhatsApp group of a client that has none yet (Admin or Engineer). Refuses an id another client has, and a
 * client that already has a group (changing a live group is a different job). Throws LinkInputError with the reason.
 */
export async function setWhatsappGroup(
  user: AppUser,
  clientId: string,
  input: { groupId: string; groupName: string },
): Promise<void> {
  assertCanMutate(user, [...GTM_OPS_ROLES])
  requireGtmUser(user)
  const groupId = normaliseGroupId(input.groupId)
  const groupName = input.groupName.replace(/\s+/g, ' ').trim()
  if (!groupId) throw new LinkInputError('Paste the group id from Periskope, for example 120363012345678901@g.us.')
  if (!groupName) throw new LinkInputError('Write the group name.')
  if (groupName.length > 120) throw new LinkInputError('Keep the group name under 120 characters.')

  const db = createAdminSupabase()
  const taken = await db.from('clients').select('client_id, client_name').eq('whatsapp_group_id', groupId)
  if (taken.error) throw new Error(`whatsapp group check: ${taken.error.message}`)
  const other = (taken.data ?? []).find((c) => c.client_id !== clientId)
  if (other) throw new LinkInputError(`${other.client_name} already has this group.`)

  const { data, error } = await db
    .from('clients')
    .update({ whatsapp_group_id: groupId, whatsapp_group_name: groupName })
    .eq('client_id', clientId)
    .is('whatsapp_group_id', null)
    .select('client_id')
  if (error) {
    if (isInvalidInput(error)) throw new LinkInputError('That client is not in Shadow Ops.')
    throw new Error(`whatsapp group set: ${error.message}`)
  }
  if (!data || data.length !== 1) {
    if (!(await clientExists(db, clientId))) throw new LinkInputError('That client is not in Shadow Ops.')
    throw new LinkInputError('This client already has a WhatsApp group.')
  }

  // Two Admins giving the same id to two clients at once: both pass the check above. Look again and undo our own
  // write if another client now has it (no unique index on the column; adding one is a schema change).
  const after = await db.from('clients').select('client_id, client_name').eq('whatsapp_group_id', groupId)
  if (after.error) throw new Error(`whatsapp group recheck: ${after.error.message}`)
  const twin = (after.data ?? []).find((c) => c.client_id !== clientId)
  if (twin) {
    const undo = await db
      .from('clients')
      .update({ whatsapp_group_id: null, whatsapp_group_name: null })
      .eq('client_id', clientId)
      .eq('whatsapp_group_id', groupId)
    if (undo.error) throw new Error(`whatsapp group undo: ${undo.error.message}`)
    throw new LinkInputError(`${twin.client_name} already has this group.`)
  }
}
