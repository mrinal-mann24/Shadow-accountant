// Pure rules for Shadow Issues (specs/shadow-issues-v1.md): who may raise, see, edit and comment, and how a create,
// an update or a comment turns into a row change with its activity entries. No I/O, safe anywhere, fully unit tested.
// lib/data/issues.ts (step 2) applies these on every read and write; the table itself is service role only.
//
//   Intern, Senior Accountant  raise; see their own issues; comment on their own
//   Admin                      raise; see all issues read-only; comment only on their own
//   Engineer                   raise; see all; edit status, priority, assignee, duplicate; comment on any
//   Engineer viewing as        read-only (role is senior_accountant then, so only issues they raised themselves)
//
// What the data layer must still do (these functions cannot, they see one row only):
//   - write an update or comment only if the row's updated_at is still the one the plan was built from
//     (.eq('updated_at', issue.updated_at)); zero rows updated means someone else changed it: ask to reload;
//   - check a duplicateOf target exists and is not itself a duplicate (no chains or loops);
//   - check an assigneeEmail belongs to an Engineer;
//   - count the reporter's issues since istDayStart(now) and call assertUnderDailyLimit before an insert.
import { ForbiddenError, safeNextPath, ViewAsReadOnlyError } from '@/lib/auth/roles'
import type { AppUser } from '@/lib/auth/types'
import { maskCredentials } from '@/lib/ai/redact'
import { istDate } from '@/lib/followups/dates'
import {
  CLOSED_STATUSES,
  commentInputSchema,
  COMMENT_MAX,
  DESCRIPTION_MAX,
  issueKey,
  issuePatchInputSchema,
  MAX_ACTIVITY,
  MAX_ISSUES_PER_DAY,
  newIssueInputSchema,
  REPORTER_ACTIVITY_MAX,
  stripUnsafeText,
  TITLE_MAX,
  type ActivityEntry,
  type IssueContext,
  type IssueRow,
  type IssueRowPatch,
  type IssueSource,
  type IssueStatus,
  type NewIssueRow,
} from './types'

/** A rule broken by valid-looking input (shown to the user as is). */
export class IssueRuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IssueRuleError'
  }
}

const READ_ONLY = 'Only the Engineer can change issues.'

function sameEmail(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()
}

export function isClosed(status: IssueStatus): boolean {
  return CLOSED_STATUSES.includes(status)
}

// ---------------------------------------------------------------- access

/** Anyone signed in may raise an issue, except while viewing as someone (read-only mode). */
export function canRaiseIssue(user: AppUser): boolean {
  return !user.viewingAs
}

/** Admins and Engineers see every issue. */
export function canSeeAllIssues(user: AppUser): boolean {
  return !user.viewingAs && (user.role === 'admin' || user.role === 'engineer')
}

export type IssueScope = { kind: 'all' } | { kind: 'reporter'; email: string }

/** What a list may return for this user: every issue, or only those they raised. */
export function issueScope(user: AppUser): IssueScope {
  return canSeeAllIssues(user) ? { kind: 'all' } : { kind: 'reporter', email: user.email.trim().toLowerCase() }
}

export function canSeeIssue(user: AppUser, issue: Pick<IssueRow, 'reporter_email'>): boolean {
  return canSeeAllIssues(user) || sameEmail(user.email, issue.reporter_email)
}

/** Status, priority, assignee and duplicate: the Engineer only, never while viewing as. */
export function canEditIssues(user: AppUser): boolean {
  return !user.viewingAs && user.role === 'engineer'
}

/** The Engineer on any issue; anyone else on an issue they raised. Never while viewing as. */
export function canCommentOn(user: AppUser, issue: Pick<IssueRow, 'reporter_email'>): boolean {
  if (user.viewingAs) return false
  return user.role === 'engineer' || sameEmail(user.email, issue.reporter_email)
}

// ---------------------------------------------------------------- context and text

const CONTEXT_TEXT_MAX = 300
const TEAMS_CONVERSATIONS = new Set(['personal', 'channel', 'groupChat'])

/** Keeps only known context fields, as clipped plain strings. A page must be a same-site path; its query is dropped. */
export function sanitizeContext(raw: unknown): IssueContext {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const out: IssueContext = {}
  if (typeof r.page === 'string') {
    // Same check as the login redirect: no control characters or backslashes, must stay on this site.
    const path = safeNextPath(r.page.split(/[?#]/)[0].trim(), '')
    if (path) out.page = clip(path, CONTEXT_TEXT_MAX)
  }
  if (typeof r.userAgent === 'string') {
    const ua = stripUnsafeText(r.userAgent).replace(/\s+/g, ' ').trim()
    if (ua) out.userAgent = clip(ua, CONTEXT_TEXT_MAX)
  }
  if (typeof r.appVersion === 'string' && /^[0-9a-f]{7,40}$/i.test(r.appVersion.trim())) {
    out.appVersion = r.appVersion.trim().slice(0, 12).toLowerCase()
  }
  if (typeof r.teamsConversation === 'string' && TEAMS_CONVERSATIONS.has(r.teamsConversation)) {
    out.teamsConversation = r.teamsConversation
  }
  return out
}

/** First `max` characters (code points, as Postgres counts them), never splitting an emoji. */
function clip(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max).join('').trimEnd()
}

/**
 * Masks credential values (people paste client logins into bug reports), then clips to the column limit. Masking can
 * make text longer ("otp 12" becomes "otp [hidden]"), so the clip can drop the last few characters of a full-length
 * text; that is accepted (the reporter typed a credential into it).
 */
function cleanText(text: string, max: number): string {
  return clip(maskCredentials(text), max)
}

/** Start of the IST day of `now`, as ISO: the window for MAX_ISSUES_PER_DAY. */
export function istDayStart(now: Date): string {
  return new Date(`${istDate(now.toISOString())}T00:00:00+05:30`).toISOString()
}

/** Throws IssueRuleError when the reporter already raised MAX_ISSUES_PER_DAY issues since istDayStart(now). */
export function assertUnderDailyLimit(raisedToday: number): void {
  if (raisedToday >= MAX_ISSUES_PER_DAY) {
    throw new IssueRuleError(`You have raised ${MAX_ISSUES_PER_DAY} issues today. Please add to an existing one or try again tomorrow.`)
  }
}

function entry(user: AppUser, now: Date, kind: ActivityEntry['kind'], extra: Partial<ActivityEntry> = {}): ActivityEntry {
  return { at: now.toISOString(), by: user.email.trim().toLowerCase(), byName: user.name, kind, ...extra }
}

function append(activity: readonly ActivityEntry[], add: readonly ActivityEntry[], limit = MAX_ACTIVITY): ActivityEntry[] {
  if (activity.length + add.length > limit) {
    throw new IssueRuleError('This issue has too much history to add more. Raise a new issue and mention this one.')
  }
  return [...activity, ...add]
}

// ---------------------------------------------------------------- create, update, comment

export type CreateOptions = { source: IssueSource; context?: unknown; now: Date }

/**
 * The row to insert for a new issue. Reporter, role, source and context come from the session and the system, never
 * from the input. Throws ViewAsReadOnlyError while viewing as, ZodError for invalid input.
 */
export function planNewIssue(user: AppUser, input: unknown, opts: CreateOptions): NewIssueRow {
  if (!canRaiseIssue(user)) throw new ViewAsReadOnlyError()
  const v = newIssueInputSchema.parse(input)
  const at = opts.now.toISOString()
  return {
    type: v.type,
    title: cleanText(v.title, TITLE_MAX),
    description: cleanText(v.description, DESCRIPTION_MAX),
    area: v.area,
    severity: v.severity,
    reporter_email: user.email.trim().toLowerCase(),
    reporter_name: user.name,
    reporter_role: user.role,
    source: opts.source,
    context: sanitizeContext(opts.context),
    activity: [entry(user, opts.now, 'created')],
    created_at: at,
    updated_at: at,
  }
}

/**
 * The change for an Engineer's edit, or null when nothing changes. Moving into a closed status sets closed_at,
 * moving out clears it. Duplicate needs the issue it duplicates (not itself); leaving Duplicate clears the link.
 * Throws ForbiddenError (ViewAsReadOnlyError while viewing as), ZodError, or IssueRuleError.
 */
export function planIssueUpdate(user: AppUser, issue: IssueRow, input: unknown, now: Date): IssueRowPatch | null {
  if (user.viewingAs) throw new ViewAsReadOnlyError()
  if (!canEditIssues(user)) throw new ForbiddenError(READ_ONLY)
  const p = issuePatchInputSchema.parse(input)

  const status = p.status ?? issue.status
  let duplicateOf = p.duplicateOf !== undefined ? p.duplicateOf : issue.duplicate_of
  if (status === 'duplicate') {
    if (duplicateOf === null) throw new IssueRuleError('Pick the issue this one duplicates.')
    if (duplicateOf === issue.number) throw new IssueRuleError('An issue cannot duplicate itself.')
  } else if (p.duplicateOf !== undefined && p.duplicateOf !== null) {
    throw new IssueRuleError('Mark the issue as Duplicate to link it to another issue.')
  } else {
    duplicateOf = null
  }

  const patch: Omit<IssueRowPatch, 'activity' | 'updated_at'> = {}
  const add: ActivityEntry[] = []
  if (status !== issue.status) {
    patch.status = status
    add.push(entry(user, now, 'status', { from: issue.status, to: status }))
    if (isClosed(status) && !isClosed(issue.status)) patch.closed_at = now.toISOString()
    if (!isClosed(status) && isClosed(issue.status)) patch.closed_at = null
  }
  if (duplicateOf !== issue.duplicate_of) {
    patch.duplicate_of = duplicateOf
    const key = (n: number | null) => (n === null ? null : issueKey(n))
    add.push(entry(user, now, 'duplicate', { from: key(issue.duplicate_of), to: key(duplicateOf) }))
  }
  if (p.priority !== undefined && p.priority !== issue.priority) {
    patch.priority = p.priority
    add.push(entry(user, now, 'priority', { from: issue.priority, to: p.priority }))
  }
  if (p.assigneeEmail !== undefined && !sameEmail(p.assigneeEmail, issue.assignee_email) && (p.assigneeEmail || issue.assignee_email)) {
    patch.assignee_email = p.assigneeEmail
    add.push(entry(user, now, 'assignee', { from: issue.assignee_email, to: p.assigneeEmail }))
  }
  if (add.length === 0) return null
  return { ...patch, activity: append(issue.activity, add), updated_at: now.toISOString() }
}

/**
 * The change for a comment. Throws ForbiddenError (ViewAsReadOnlyError while viewing as) when the user may not
 * comment here, ZodError for an empty or too long comment, IssueRuleError when the history is full. Reporters stop
 * at REPORTER_ACTIVITY_MAX so the Engineer always has room to close the issue.
 */
export function planComment(user: AppUser, issue: IssueRow, text: unknown, now: Date): Pick<IssueRowPatch, 'activity' | 'updated_at'> {
  if (user.viewingAs) throw new ViewAsReadOnlyError()
  if (!canCommentOn(user, issue)) throw new ForbiddenError('You can only comment on issues you raised.')
  const body = cleanText(commentInputSchema.parse(text), COMMENT_MAX)
  const limit = canEditIssues(user) ? MAX_ACTIVITY : REPORTER_ACTIVITY_MAX
  return { activity: append(issue.activity, [entry(user, now, 'comment', { text: body })], limit), updated_at: now.toISOString() }
}
