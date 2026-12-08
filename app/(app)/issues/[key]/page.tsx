import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { formatAgo, formatDateTime } from '@/components/accountant/logic'
import { IssueCommentBox, IssueEditPanel } from '@/components/issues/issue-forms'
import { activitySentence } from '@/components/issues/logic'
import { issueHref, PriorityChip, SeverityChip, StatusChip, TypeChip } from '@/components/issues/parts'
import { requireUser } from '@/lib/auth/session'
import { ROLE_LABELS } from '@/lib/auth/types'
import { getIssue, issueEngineerNames, listIssueAssignees, type IssueAssignee } from '@/lib/data'
import { canCommentOn, canEditIssues, canSeeAllIssues } from '@/lib/issues/rules'
import { ISSUE_AREA_LABELS, issueKey, parseIssueKey, type IssueRow } from '@/lib/issues/types'

// One issue (specs/shadow-issues-v1.md, screen 2). Anyone who may see it reads the details and history; the Engineer
// edits; the Engineer and the reporter comment. An issue someone may not see is a plain 404, like one that does not exist.
export const dynamic = 'force-dynamic'
// The issue actions run here, and their Teams cards (after()) share this limit.
export const maxDuration = 60

type Props = { params: Promise<{ key: string }> }

/** The key from the URL as an issue number, or null. A broken escape such as %E0%A4 is a 404, not a crash. */
function keyNumber(raw: string): number | null {
  try {
    return parseIssueKey(decodeURIComponent(raw))
  } catch {
    return null
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const n = keyNumber((await params).key)
  return { title: n ? issueKey(n) : 'Issue' }
}

type User = Parameters<typeof listIssueAssignees>[0]

/** Engineers to assign to. A failed lookup leaves the list empty (the save still checks on the server). */
async function loadAssignees(user: User): Promise<IssueAssignee[]> {
  try {
    return await listIssueAssignees(user)
  } catch (e) {
    console.error('[issues] assignee list failed', e)
    return []
  }
}

/** Engineer names for people who cannot edit. A failed lookup falls back to emails. */
async function loadNames(user: User): Promise<Map<string, string>> {
  try {
    return await issueEngineerNames(user)
  } catch (e) {
    console.error('[issues] engineer names failed', e)
    return new Map()
  }
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  )
}

function History({ issue, now, nameOf }: { issue: IssueRow; now: Date; nameOf: (email: string) => string }) {
  return (
    <ol className="flex flex-col gap-3">
      {issue.activity.map((e, i) =>
        e.kind === 'comment' ? (
          <li key={i} className="rounded-xl border bg-card p-3.5">
            <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{e.byName}</span>
              <time dateTime={e.at} title={formatDateTime(e.at)}>
                {formatAgo(e.at, now)}
              </time>
            </p>
            <p className="mt-1.5 text-sm whitespace-pre-wrap">{e.text}</p>
          </li>
        ) : (
          <li key={i} className="flex flex-wrap items-baseline gap-x-2 px-1 text-xs text-muted-foreground">
            <span>
              <span className="font-medium text-foreground">{e.byName}</span> {activitySentence(e, nameOf)}
            </span>
            <time dateTime={e.at} title={formatDateTime(e.at)}>
              {formatAgo(e.at, now)}
            </time>
          </li>
        ),
      )}
    </ol>
  )
}

export default async function IssuePage({ params }: Props) {
  const user = await requireUser()
  const n = keyNumber((await params).key)
  if (n === null) notFound()
  const issue = await getIssue(user, n)
  if (!issue) notFound()

  const now = new Date()
  const canEdit = canEditIssues(user)
  const canComment = canCommentOn(user, issue)
  const seesAll = canSeeAllIssues(user)
  // Names only when the issue has ever had an assignee, so most pages skip the lookup.
  const needsNames = issue.assignee_email !== null || issue.activity.some((e) => e.kind === 'assignee')
  const assignees = canEdit ? await loadAssignees(user) : []
  const names = canEdit ? new Map(assignees.map((a) => [a.email, a.name])) : needsNames ? await loadNames(user) : new Map<string, string>()
  const nameOf = (email: string) => names.get(email) ?? email
  const assigneeName = issue.assignee_email ? nameOf(issue.assignee_email) : null

  return (
    <div className="mx-auto max-w-6xl">
      <Link href="/issues" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden />
        {seesAll ? 'Issues' : 'My issues'}
      </Link>

      <header className="anim-rise mb-6">
        <p className="mb-2 flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm text-muted-foreground">{issueKey(issue.number)}</span>
          <StatusChip status={issue.status} />
          <TypeChip type={issue.type} />
          <SeverityChip severity={issue.severity} />
          <PriorityChip priority={issue.priority} />
          {seesAll && !canEdit && (
            <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-muted-foreground" title="Only the Engineer can change issues.">
              Read only
            </span>
          )}
        </p>
        <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] md:text-[30px]">{issue.title}</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Raised by {issue.reporter_name} ({ROLE_LABELS[issue.reporter_role]}) on {formatDateTime(issue.created_at)}
          {issue.source === 'teams' ? ' from Teams' : ''}
        </p>
      </header>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-5">
          <section aria-labelledby="desc-h" className="anim-rise rounded-2xl border bg-card p-5">
            <h2 id="desc-h" className="sr-only">
              Details
            </h2>
            {issue.description ? (
              <p className="text-sm whitespace-pre-wrap">{issue.description}</p>
            ) : (
              <p className="text-sm text-muted-foreground">No details were added.</p>
            )}
          </section>

          <section aria-labelledby="hist-h" className="anim-rise anim-d1 flex flex-col gap-3">
            <h2 id="hist-h" className="text-[17px] font-semibold tracking-[-0.01em]">
              History and comments
            </h2>
            <History issue={issue} now={now} nameOf={nameOf} />
            {canComment ? (
              <IssueCommentBox
                number={issue.number}
                primary={!canEdit}
                placeholder={canEdit ? 'Note for the reporter' : 'Add more detail, or reply to the Engineer'}
              />
            ) : (
              <p className="text-xs text-muted-foreground">
                {user.viewingAs ? 'You are viewing as someone else, so this page is read only.' : 'Only the Engineer and the person who raised it can comment.'}
              </p>
            )}
          </section>
        </div>

        <aside className="anim-rise anim-d2 flex flex-col gap-4">
          {canEdit && (
            <section aria-labelledby="edit-h" className="rounded-2xl border bg-card p-4">
              <h2 id="edit-h" className="mb-3 text-sm font-semibold">
                Triage
              </h2>
              <IssueEditPanel
                number={issue.number}
                status={issue.status}
                priority={issue.priority}
                assigneeEmail={issue.assignee_email}
                duplicateOf={issue.duplicate_of}
                updatedAt={issue.updated_at}
                assignees={assignees}
              />
            </section>
          )}
          <section aria-labelledby="facts-h" className="rounded-2xl border bg-card p-4">
            <h2 id="facts-h" className="sr-only">
              Facts
            </h2>
            <dl className="flex flex-col gap-3">
              <Detail label="Where">{ISSUE_AREA_LABELS[issue.area]}</Detail>
              {issue.duplicate_of !== null && (
                <Detail label="Duplicate of">
                  <Link href={issueHref(issue.duplicate_of)} className="font-mono text-primary underline-offset-4 hover:underline">
                    {issueKey(issue.duplicate_of)}
                  </Link>
                </Detail>
              )}
              {!canEdit && <Detail label="Assignee">{assigneeName ?? 'Nobody yet'}</Detail>}
              {issue.closed_at && <Detail label="Closed">{formatDateTime(issue.closed_at)}</Detail>}
              {issue.context.page && (
                <Detail label="Page">
                  <span className="font-mono text-xs">{issue.context.page}</span>
                </Detail>
              )}
              {seesAll && issue.context.userAgent && (
                <Detail label="Browser">
                  <span className="text-xs text-muted-foreground">{issue.context.userAgent}</span>
                </Detail>
              )}
              {seesAll && issue.context.appVersion && (
                <Detail label="Version">
                  <span className="font-mono text-xs">{issue.context.appVersion}</span>
                </Detail>
              )}
            </dl>
          </section>
        </aside>
      </div>
    </div>
  )
}
