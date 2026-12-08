'use server'
// Shadow Issues mutations (specs/shadow-issues-v1.md). requireUser runs outside try so its redirects are not swallowed.
// Only messages written for users are shown; anything else (database text) is logged and replaced.
// Teams cards go out after the response (next/server after), best effort: a failed send never fails the action.
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { after } from 'next/server'
import { ZodError } from 'zod'
import { requireUser } from '@/lib/auth/session'
import { ForbiddenError } from '@/lib/auth/roles'
import { commentOnIssue, createIssue, IssueConflictError, IssueNotFoundError, updateIssue } from '@/lib/data'
import { issueInputMessage } from '@/lib/issues/messages'
import { entriesAt, notifyIssue } from '@/lib/issues/notify'
import { IssueRuleError } from '@/lib/issues/rules'
import { COMMENT_MAX, issueKey, type IssueRow } from '@/lib/issues/types'

export type ReportIssueResult = { ok: true; key: string } | { ok: false; error: string }
export type IssueActionResult = { ok: true } | { ok: false; error: string }

const GENERIC = 'Could not send the issue. Please try again.'

/**
 * Raises an issue from the report sheet. `input` is the form (type, title, description, area, severity) and `page` the
 * path it was sent from; both are untrusted and checked in lib/issues/rules.ts. The reporter comes from the session.
 */
export async function reportIssueAction(input: unknown, page: unknown): Promise<ReportIssueResult> {
  const user = await requireUser()
  let issue: IssueRow
  const now = new Date()
  try {
    const h = await headers()
    issue = await createIssue(user, input, {
      source: 'web',
      context: { page, userAgent: h.get('user-agent') ?? undefined, appVersion: process.env.VERCEL_GIT_COMMIT_SHA },
      now,
    })
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: issueInputMessage(e) }
    // ForbiddenError covers ViewAsReadOnlyError; IssueRuleError is the daily limit. Both are written for users.
    if (e instanceof ForbiddenError || e instanceof IssueRuleError) return { ok: false, error: e.message }
    console.error('[issues] reportIssueAction failed', e)
    return { ok: false, error: GENERIC }
  }
  // Outside the try: the issue is saved, so nothing from here on may turn into "could not send" (and a retry).
  after(() => notifyIssue(issue, entriesAt(issue, now)))
  revalidatePath('/issues')
  return { ok: true, key: issueKey(issue.number) }
}

/** Errors whose text is written for users: access, view-as, not found, someone else saved first, and broken rules. */
function userMessage(e: unknown): string | null {
  if (e instanceof ForbiddenError || e instanceof IssueRuleError || e instanceof IssueNotFoundError || e instanceof IssueConflictError) {
    return e.message
  }
  return null
}

/** A server action can be called with anything, so the issue number is checked before it is used. */
const isIssueNumber = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0
const BAD_NUMBER = 'That issue was not found. Reload the page and try again.'

function revalidateIssue(number: number) {
  revalidatePath('/issues')
  revalidatePath(`/issues/${issueKey(number)}`)
}

/** The Engineer's change to status, priority, assignee or duplicate. Only the fields that changed need to be sent. */
export async function updateIssueAction(number: number, input: unknown): Promise<IssueActionResult> {
  const user = await requireUser()
  if (!isIssueNumber(number)) return { ok: false, error: BAD_NUMBER }
  let issue: IssueRow
  const now = new Date()
  try {
    issue = await updateIssue(user, number, input, now)
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: 'That change is not valid. Reload the page and try again.' }
    const shown = userMessage(e)
    if (shown) return { ok: false, error: shown }
    console.error('[issues] updateIssueAction failed', e)
    return { ok: false, error: 'Could not save the change. Please try again.' }
  }
  after(() => notifyIssue(issue, entriesAt(issue, now)))
  revalidateIssue(number)
  return { ok: true }
}

/** A comment from the Engineer (any issue) or the reporter (their own). */
export async function commentIssueAction(number: number, text: unknown): Promise<IssueActionResult> {
  const user = await requireUser()
  if (!isIssueNumber(number)) return { ok: false, error: BAD_NUMBER }
  let issue: IssueRow
  const now = new Date()
  try {
    issue = await commentOnIssue(user, number, text, now)
  } catch (e) {
    if (e instanceof ZodError) {
      const tooLong = e.issues[0]?.code === 'too_big'
      return { ok: false, error: tooLong ? `Keep the comment to ${COMMENT_MAX.toLocaleString('en-IN')} characters or fewer.` : 'Write a comment first.' }
    }
    const shown = userMessage(e)
    if (shown) return { ok: false, error: shown }
    console.error('[issues] commentIssueAction failed', e)
    return { ok: false, error: 'Could not add the comment. Please try again.' }
  }
  after(() => notifyIssue(issue, entriesAt(issue, now)))
  revalidateIssue(number)
  return { ok: true }
}
