import 'server-only'
import type { AppUser } from '@/lib/auth/types'
import { ForbiddenError, isTrustedSessionUser, ViewAsReadOnlyError } from '@/lib/auth/roles'
import type { Database, Json } from '@/lib/db/database.types'
import {
  assertUnderDailyLimit,
  canEditIssues,
  canSeeIssue,
  IssueRuleError,
  issueScope,
  istDayStart,
  planComment,
  planIssueUpdate,
  planNewIssue,
} from '@/lib/issues/rules'
import {
  issueKey,
  MAX_ISSUE_NUMBER,
  type ActivityEntry,
  type IssueContext,
  type IssueRow,
  type IssueRowPatch,
  type IssueSource,
} from '@/lib/issues/types'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { fetchAll } from './paginate'
import type { Db } from './scope'

// Shadow Issues data access (specs/shadow-issues-v1.md). Table public.shadow_issues is service role only; every
// function here takes the signed-in AppUser and applies lib/issues/rules.ts:
//   list / get   Admin and Engineer: all issues. Everyone else: only issues they raised (by login email). An issue
//                someone may not see reads as "not found", so its existence is not given away.
//   create       anyone, not while viewing as; at most MAX_ISSUES_PER_DAY per person per IST day.
//   update       Engineer only. A duplicate must point at an existing issue that is not itself a duplicate; an
//                assignee must be an Engineer.
//   comment      Engineer on any issue, others on their own.
// Updates and comments are written only if the row is unchanged since it was read (updated_at compare-and-swap),
// so a comment and a status change made at the same moment never overwrite each other's history.
// reporter_email and assignee_email are always stored lower-case (rules.ts lower-cases them before any write), so the
// plain .eq() filters below match regardless of how someone typed their login.

type DbRow = Database['public']['Tables']['shadow_issues']['Row']

const TABLE = 'shadow_issues'
const COLUMNS =
  'id, number, type, title, description, area, severity, priority, status, assignee_email, duplicate_of, reporter_email, ' +
  'reporter_name, reporter_role, source, context, activity, created_at, updated_at, closed_at'
/** The list is small (tens a month); this only stops a runaway read. */
const MAX_LIST = 5000
const READ_ONLY = 'Only the Engineer can change issues.'

export const ISSUE_NOT_FOUND = 'Issue not found.'

/** The issue does not exist or the user may not see it (the same answer for both). */
export class IssueNotFoundError extends Error {
  constructor() {
    super(ISSUE_NOT_FOUND)
    this.name = 'IssueNotFoundError'
  }
}

/** Someone else changed the issue after it was read. The caller should reload and try again. */
export class IssueConflictError extends Error {
  constructor() {
    super('Someone else changed this issue just now. Reload the page and try again.')
    this.name = 'IssueConflictError'
  }
}

function toIssue(r: DbRow): IssueRow {
  const context = r.context && typeof r.context === 'object' && !Array.isArray(r.context) ? (r.context as IssueContext) : {}
  const activity = Array.isArray(r.activity) ? (r.activity as unknown as ActivityEntry[]) : []
  // Enum columns are guaranteed by the table's check constraints.
  return { ...r, context, activity } as IssueRow
}

function validNumber(n: number): boolean {
  return Number.isSafeInteger(n) && n > 0 && n <= MAX_ISSUE_NUMBER
}

async function readByNumber(db: Db, n: number): Promise<IssueRow | null> {
  if (!validNumber(n)) return null
  const { data, error } = await db.from(TABLE).select(COLUMNS).eq('number', n).maybeSingle()
  if (error) throw new Error(`issue read: ${error.message}`)
  return data ? toIssue(data as unknown as DbRow) : null
}

/** The issue if this user may see it, else IssueNotFoundError. */
async function readVisible(db: Db, user: AppUser, n: number): Promise<IssueRow> {
  const row = await readByNumber(db, n)
  if (!row || !canSeeIssue(user, row)) throw new IssueNotFoundError()
  return row
}

/** Writes `patch` only if the row still has the updated_at it was read with. */
async function writeIfUnchanged(db: Db, row: IssueRow, patch: IssueRowPatch | Pick<IssueRowPatch, 'activity' | 'updated_at'>): Promise<IssueRow> {
  const { data, error } = await db
    .from(TABLE)
    .update({ ...patch, activity: patch.activity as unknown as Json })
    .eq('id', row.id)
    .eq('updated_at', row.updated_at)
    .select(COLUMNS)
  if (error) throw new Error(`issue update: ${error.message}`)
  const rows = (data ?? []) as unknown as DbRow[]
  if (rows.length !== 1) throw new IssueConflictError()
  return toIssue(rows[0])
}

// ---------------------------------------------------------------- reads

/** Every issue this user may see, newest first. */
export async function listIssues(user: AppUser): Promise<IssueRow[]> {
  const db = createAdminSupabase()
  const scope = issueScope(user)
  const rows = await fetchAll(
    'issues list',
    (from, to) => {
      const base = db.from(TABLE).select(COLUMNS)
      const scoped = scope.kind === 'all' ? base : base.eq('reporter_email', scope.email)
      return scoped.order('number', { ascending: false }).range(from, to)
    },
    { maxRows: MAX_LIST },
  )
  return (rows as unknown as DbRow[]).map(toIssue)
}

/** One issue by its number (SHD-12 is 12), or null when it does not exist or this user may not see it. */
export async function getIssue(user: AppUser, number: number): Promise<IssueRow | null> {
  const row = await readByNumber(createAdminSupabase(), number)
  return row && canSeeIssue(user, row) ? row : null
}

export type IssueAssignee = { email: string; name: string }

/** Engineers (app_metadata.role 'engineer'), the only people an issue can be assigned to. */
async function loadEngineers(db: Db): Promise<IssueAssignee[]> {
  const out: IssueAssignee[] = []
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 })
    if (error) throw new Error(`issue assignees: ${error.message}`)
    for (const u of data.users) {
      // Same trust rule as sign-in: a confirmed account whose every identity is the work (azure) login.
      if (u.app_metadata?.role !== 'engineer' || !u.email || !isTrustedSessionUser(u)) continue
      const meta = u.user_metadata ?? {}
      const name = typeof meta.full_name === 'string' ? meta.full_name : typeof meta.name === 'string' ? meta.name : u.email
      out.push({ email: u.email.trim().toLowerCase(), name })
    }
    if (data.users.length < 200) break
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

function assertCanEdit(user: AppUser): void {
  if (user.viewingAs) throw new ViewAsReadOnlyError()
  if (!canEditIssues(user)) throw new ForbiddenError(READ_ONLY)
}

/**
 * Engineer names by email, so everyone who can see an issue reads who it is assigned to by name, not by email.
 * Any signed-in user: Engineer names are not client data.
 */
export async function issueEngineerNames(user: AppUser): Promise<Map<string, string>> {
  if (!user.email) return new Map()
  return new Map((await loadEngineers(createAdminSupabase())).map((a) => [a.email, a.name]))
}

/** Who an issue can be assigned to. Engineer only (the only role that edits). */
export async function listIssueAssignees(user: AppUser): Promise<IssueAssignee[]> {
  assertCanEdit(user)
  return loadEngineers(createAdminSupabase())
}

// ---------------------------------------------------------------- writes

export type CreateIssueOptions = { source: IssueSource; context?: unknown; now?: Date }

/**
 * Raises a new issue for this user. Throws ViewAsReadOnlyError while viewing as, ZodError for invalid input,
 * IssueRuleError past the daily limit.
 */
export async function createIssue(user: AppUser, input: unknown, opts: CreateIssueOptions): Promise<IssueRow> {
  const now = opts.now ?? new Date()
  const row = planNewIssue(user, input, { source: opts.source, context: opts.context, now })
  const db = createAdminSupabase()
  const { count, error: countError } = await db
    .from(TABLE)
    .select('id', { count: 'exact', head: true })
    .eq('reporter_email', row.reporter_email)
    .gte('created_at', istDayStart(now))
  if (countError) throw new Error(`issue count: ${countError.message}`)
  if (count === null) throw new Error('issue count: no count returned')
  // Count then insert is not atomic: two raised in the same instant can pass at 19. Fine for a limit that only stops
  // a runaway script in an internal tool.
  assertUnderDailyLimit(count)

  const { data, error } = await db
    .from(TABLE)
    .insert({ ...row, context: row.context as Json, activity: row.activity as unknown as Json })
    .select(COLUMNS)
  if (error) throw new Error(`issue insert: ${error.message}`)
  const inserted = (data ?? []) as unknown as DbRow[]
  if (inserted.length !== 1) throw new Error('issue insert: no row returned')
  return toIssue(inserted[0])
}

/**
 * The Engineer's change to status, priority, assignee or duplicate. Returns the issue as saved (unchanged when the
 * input changes nothing). Throws ForbiddenError (ViewAsReadOnlyError while viewing as) before reading anything,
 * then IssueNotFoundError, ZodError, IssueRuleError or IssueConflictError.
 */
export async function updateIssue(user: AppUser, number: number, input: unknown, now: Date = new Date()): Promise<IssueRow> {
  assertCanEdit(user)
  const db = createAdminSupabase()
  const row = await readVisible(db, user, number)
  const patch = planIssueUpdate(user, row, input, now)
  if (!patch) return row

  if (patch.duplicate_of !== undefined && patch.duplicate_of !== null) {
    const target = await readByNumber(db, patch.duplicate_of)
    if (!target) throw new IssueRuleError(`${issueKey(patch.duplicate_of)} does not exist.`)
    if (target.status === 'duplicate') {
      const original = target.duplicate_of === null ? '' : ` Link it to ${issueKey(target.duplicate_of)} instead.`
      throw new IssueRuleError(`${issueKey(target.number)} is itself a duplicate.${original}`)
    }
    // An issue others already point at cannot become a duplicate itself, or the links would form a chain.
    const { count, error } = await db
      .from(TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('duplicate_of', row.number)
    if (error) throw new Error(`issue duplicates: ${error.message}`)
    if (count === null) throw new Error('issue duplicates: no count returned')
    if (count > 0) throw new IssueRuleError(`Other issues are duplicates of ${issueKey(row.number)}. Link them to ${issueKey(target.number)} first.`)
  }
  if (patch.assignee_email) {
    const engineers = await loadEngineers(db)
    if (!engineers.some((e) => e.email === patch.assignee_email)) throw new IssueRuleError('Issues can only be assigned to an Engineer.')
  }
  return writeIfUnchanged(db, row, patch)
}

/**
 * Adds a comment. The Engineer may comment on any issue, anyone else only on their own. Throws IssueNotFoundError,
 * ForbiddenError (ViewAsReadOnlyError while viewing as), ZodError, IssueRuleError or IssueConflictError.
 */
export async function commentOnIssue(user: AppUser, number: number, text: unknown, now: Date = new Date()): Promise<IssueRow> {
  const db = createAdminSupabase()
  const row = await readVisible(db, user, number)
  return writeIfUnchanged(db, row, planComment(user, row, text, now))
}
