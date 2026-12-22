import 'server-only'
import type { AppUser } from '@/lib/auth/types'
import { ForbiddenError } from '@/lib/auth/roles'
import { addBusinessDays, istDate, istEndOfDay, teamReminderAt } from '@/lib/followups/dates'
import { FOLLOW_UP_COLS, toFollowUpRow, viewsForRows } from '@/lib/followups/store'
import type { FollowUpAction, FollowUpRow, FollowUpView } from '@/lib/followups/types'
import { createAdminSupabase } from '@/lib/supabase/admin'
import type { Database } from '@/lib/db/types'
import { parseEnabled } from '@/lib/touches/ledger'
import { NUDGES_LEDGER_KEY, parseNudgeLedger } from '@/lib/touches/nudge-ledger'
import { nudgesMode, reminderBlock } from '@/lib/touches/reminder-check'
import { TOUCHES_ENABLED_KEY } from '@/lib/touches/types'
import { chunk, fetchAll } from './paginate'
import { assertCanMutate, canAccessClient, isInvalidInput, scopedClientIds, scopeOf } from './scope'

// Follow-ups for screens and buttons (client page, home, Teams card actions). Scoped by the signed-in user
// like conversations.ts: senior accountants see their own clients, admins and engineers see all.

type DbRow = Database['public']['Tables']['follow_ups']['Row']
const UNRESOLVED = ['open', 'missed']
const CLOSED = ['done', 'cancelled']
/**
 * An item created more than this long after its source message was found while scanning old messages (the
 * pilot's 30-day backfill). Same rule as HISTORY_MS in lib/followups/job.ts, which never alerts for these.
 */
const HISTORY_MS = 24 * 60 * 60_000

/** True for an item found while scanning old messages (created more than 24 h after its source message). */
export function isHistoryItem(v: Pick<FollowUpView, 'createdAt' | 'sourceAt'>): boolean {
  const created = Date.parse(v.createdAt)
  const source = Date.parse(v.sourceAt)
  if (Number.isNaN(created) || Number.isNaN(source)) return false
  return created - source > HISTORY_MS
}

/** One client's follow-ups, newest first. status 'open' (default) means open or missed. [] when out of scope. */
export async function listFollowUps(
  user: AppUser,
  clientId: string,
  o: { status?: 'open' | 'all'; limit?: number } = {},
): Promise<FollowUpView[]> {
  const db = createAdminSupabase()
  if (!(await canAccessClient(db, user, clientId))) return []
  const limit = Math.max(1, Math.min(o.limit ?? 50, 500))
  let q = db.from('follow_ups').select(FOLLOW_UP_COLS).eq('client_id', clientId)
  if ((o.status ?? 'open') === 'open') q = q.in('status', UNRESOLVED)
  const { data, error } = await q
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit)
  if (error) throw new Error(`listFollowUps: ${error.message}`)
  return viewsForRows(db, ((data ?? []) as DbRow[]).map(toFollowUpRow))
}

/** End of the IST calendar day of `now` (23:59:59.999 IST), as ISO. */
function endOfIstDay(now: Date): string {
  return new Date(`${istDate(now.toISOString())}T23:59:59.999+05:30`).toISOString()
}

/**
 * Open or missed follow-ups across the user's clients that need attention: due by the end of today (IST) or a
 * repeat ask. Most overdue first (due time, or created time when there is none). Default limit 20.
 * Items found while scanning old messages (isHistoryItem) are left out; the client page still shows them.
 * `since` (Home) also leaves out items due before it, and repeat asks raised before it. `before` is the other half:
 * only the items `since` with the same time leaves out.
 */
export async function listDueFollowUps(
  user: AppUser,
  o: { limit?: number; now?: Date; since?: Date; before?: Date } = {},
): Promise<FollowUpView[]> {
  const db = createAdminSupabase()
  const ids = await scopedClientIds(db, user)
  if (ids && ids.length === 0) return []
  const limit = Math.max(1, Math.min(o.limit ?? 20, 200))
  const until = endOfIstDay(o.now ?? new Date())
  const since = o.since?.toISOString()

  const read = async (part: string[] | null): Promise<DbRow[]> => {
    const due = await fetchAll('listDueFollowUps', (from, to) => {
      let q = db.from('follow_ups').select(FOLLOW_UP_COLS).in('status', UNRESOLVED).lte('due_at', until)
      if (since) q = q.gte('due_at', since)
      if (part) q = q.in('client_id', part)
      return q.order('due_at', { ascending: true }).order('id').range(from, to)
    })
    const repeats = await fetchAll('listDueFollowUps', (from, to) => {
      let q = db.from('follow_ups').select(FOLLOW_UP_COLS).in('status', UNRESOLVED).eq('kind', 'repeat_ask')
      if (since) q = q.gte('created_at', since)
      if (part) q = q.in('client_id', part)
      return q.order('created_at', { ascending: true }).order('id').range(from, to)
    })
    return [...(due as DbRow[]), ...(repeats as DbRow[])]
  }

  const all: DbRow[] = []
  if (ids === null) all.push(...(await read(null)))
  else for (const part of chunk(ids)) all.push(...(await read(part)))

  const byId = new Map<string, FollowUpRow>()
  for (const r of all) if (!byId.has(r.id)) byId.set(r.id, toFollowUpRow(r))
  const key = (r: FollowUpRow) => r.due_at ?? r.created_at
  const before = o.before?.getTime() ?? Infinity
  const rows = [...byId.values()].filter((r) => Date.parse(key(r)) < before).sort((a, b) => Date.parse(key(a)) - Date.parse(key(b)) || a.id.localeCompare(b.id))
  // History needs the source message time, so filter the views and only then apply the limit.
  const out: FollowUpView[] = []
  for (const part of chunk(rows)) {
    for (const v of await viewsForRows(db, part)) {
      if (isHistoryItem(v)) continue
      out.push(v)
      if (out.length >= limit) return out
    }
  }
  return out
}

/**
 * Done, cancel or extend one follow-up. Senior accountant or intern (own clients) or admin, never while viewing as.
 * Throws ForbiddenError when the follow-up's client is outside the user's scope, Error('Follow-up not found.'),
 * Error('This follow-up is already closed.') or, for extend on a repeat ask,
 * Error('Only promises and document requests can be extended.'). Extend moves the deadline to 19:00 IST one
 * business day after the later of now and the current deadline, and reopens a missed item. It also clears the
 * alert state (escalated_at, reminder_count and, for documents, last_reminded_at), so the new deadline gets its own
 * "due today" reminder and escalation, and a document starts a fresh chase cycle.
 */
export async function followUpAction(
  user: AppUser,
  id: string,
  action: FollowUpAction,
  now = new Date(),
): Promise<FollowUpView> {
  assertCanMutate(user, ['senior_accountant', 'intern', 'admin'])
  const db = createAdminSupabase()
  const { data, error } = id
    ? await db.from('follow_ups').select(FOLLOW_UP_COLS).eq('id', id).maybeSingle()
    : { data: null, error: null }
  if (error && !isInvalidInput(error)) throw new Error(`followUpAction: ${error.message}`)
  if (!data) throw new Error('Follow-up not found.')
  const row = toFollowUpRow(data as DbRow)
  if (!scopeOf(user).all && !(await canAccessClient(db, user, row.client_id))) throw new ForbiddenError()
  if (CLOSED.includes(row.status)) throw new Error('This follow-up is already closed.')

  const at = now.toISOString()
  let patch: Database['public']['Tables']['follow_ups']['Update']
  if (action === 'done' || action === 'cancel') {
    patch = { status: action === 'done' ? 'done' : 'cancelled', resolved_by: user.email, resolved_at: at }
  } else if (action === 'extend') {
    if (row.kind !== 'promise' && row.kind !== 'document') {
      throw new Error('Only promises and document requests can be extended.')
    }
    const dueMs = row.due_at ? Date.parse(row.due_at) : NaN
    const from = Number.isNaN(dueMs) || dueMs < now.getTime() ? at : new Date(dueMs).toISOString()
    patch = {
      due_at: istEndOfDay(addBusinessDays(from, 1)),
      status: 'open',
      escalated_at: null,
      reminder_count: 0,
      ...(row.kind === 'document' ? { last_reminded_at: null } : {}),
    }
  } else {
    throw new Error('Unknown follow-up action.')
  }

  // The status guard makes a close by the job in the meantime win: nothing is updated and the user is told.
  const res = await db.from('follow_ups').update(patch).eq('id', id).in('status', UNRESOLVED).select(FOLLOW_UP_COLS)
  if (res.error) throw new Error(`followUpAction: ${res.error.message}`)
  const updated = ((res.data ?? []) as DbRow[])[0]
  if (!updated) throw new Error('This follow-up is already closed.')
  const [view] = await viewsForRows(db, [toFollowUpRow(updated)])
  return view
}

type Db = ReturnType<typeof createAdminSupabase>

/**
 * Why Shadow cannot send a client reminder for this document (reminder-check.ts), or null when it can. Reads settings
 * touches_enabled and nudges_sent, the same switches the nudges job reads.
 */
async function reminderBlockFor(db: Db, i: { clientId: string; followUpId: string; item: string; today?: Date }): Promise<string | null> {
  const { data, error } = await db.from('settings').select('key, value').in('key', [TOUCHES_ENABLED_KEY, NUDGES_LEDGER_KEY])
  if (error) throw new Error(`reminder settings: ${error.message}`)
  const value = (key: string) => ((data ?? []) as { key: string; value: string | null }[]).find((r) => r.key === key)?.value ?? null
  return reminderBlock({
    ...i,
    enabled: parseEnabled(value(TOUCHES_ENABLED_KEY)),
    ledger: parseNudgeLedger(value(NUDGES_LEDGER_KEY)).ledger,
    mode: nudgesMode(),
  })
}

/**
 * For Ask Shadow's proposeReminder: one open follow-up of a client in the user's scope, with `blocked` set to why
 * Shadow cannot remind the client about it (null when it can, and for anything that is not a document request).
 * Null when the follow-up is not open or not in scope.
 */
export async function followUpReminderInfo(
  user: AppUser,
  clientId: string,
  id: string,
): Promise<{ kind: string; item: string; blocked: string | null } | null> {
  const f = (await listFollowUps(user, clientId, { status: 'open', limit: 500 })).find((x) => x.id === id)
  if (!f) return null
  const blocked = f.kind === 'document' ? await reminderBlockFor(createAdminSupabase(), { clientId, followUpId: f.id, item: f.item }) : null
  return { kind: f.kind, item: f.item, blocked }
}

/**
 * "Remind client on": the team sets when Shadow reminds the client about one open (or missed) document request.
 * Same roles and scope as followUpAction. `dateYmd` and `hm` are IST and checked by teamReminderAt (a weekday, office
 * hours, future, within 30 days). The time becomes the item's due_at, so the reminder job (lib/touches/nudge-plan)
 * waits for it and the team's own chase cards start then too. Clears the alert state like Extend. The two-reminder
 * limit per item still applies: reminders already sent are not reset.
 * Throws the same errors as followUpAction, Error('Only document requests get client reminders.'),
 * Error(<teamReminderAt message>) or Error(<reminderBlock message>) when Shadow could not send the reminder (switched
 * off, client not in the reminder pilot, a sensitive item, or 2 reminders already sent).
 */
export async function setFollowUpReminder(
  user: AppUser,
  id: string,
  dateYmd: string,
  hm: string,
  now = new Date(),
): Promise<FollowUpView> {
  assertCanMutate(user, ['senior_accountant', 'intern', 'admin'])
  const when = teamReminderAt(dateYmd, hm, now)
  if (!when.ok) throw new Error(when.error)
  const db = createAdminSupabase()
  const { data, error } = id
    ? await db.from('follow_ups').select(FOLLOW_UP_COLS).eq('id', id).maybeSingle()
    : { data: null, error: null }
  if (error && !isInvalidInput(error)) throw new Error(`setFollowUpReminder: ${error.message}`)
  if (!data) throw new Error('Follow-up not found.')
  const row = toFollowUpRow(data as DbRow)
  if (!scopeOf(user).all && !(await canAccessClient(db, user, row.client_id))) throw new ForbiddenError()
  if (CLOSED.includes(row.status)) throw new Error('This follow-up is already closed.')
  if (row.kind !== 'document') throw new Error('Only document requests get client reminders.')
  const blocked = await reminderBlockFor(db, { clientId: row.client_id, followUpId: row.id, item: row.item, ...(istDate(when.at) === istDate(now.toISOString()) ? { today: now } : {}) })
  if (blocked) throw new Error(blocked)

  const patch: Database['public']['Tables']['follow_ups']['Update'] = {
    due_at: when.at,
    status: 'open',
    escalated_at: null,
    reminder_count: 0,
    last_reminded_at: null,
  }
  const res = await db.from('follow_ups').update(patch).eq('id', id).in('status', UNRESOLVED).select(FOLLOW_UP_COLS)
  if (res.error) throw new Error(`setFollowUpReminder: ${res.error.message}`)
  const updated = ((res.data ?? []) as DbRow[])[0]
  if (!updated) throw new Error('This follow-up is already closed.')
  const [view] = await viewsForRows(db, [toFollowUpRow(updated)])
  return view
}
