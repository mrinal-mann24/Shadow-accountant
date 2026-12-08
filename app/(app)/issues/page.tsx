import type { Metadata } from 'next'
import Link from 'next/link'
import { PageHeader } from '@/components/accountant/ui'
import { boardColumns, filterIssues, issuesHref, matchesStatus, parseIssueFilters, reporterOptions } from '@/components/issues/logic'
import { IssueBoard, IssueFiltersForm, IssueList } from '@/components/issues/parts'
import { requireUser } from '@/lib/auth/session'
import { listIssues } from '@/lib/data'
import { canEditIssues, canSeeAllIssues, isClosed } from '@/lib/issues/rules'
import { cn } from '@/lib/utils'

// Shadow Issues (specs/shadow-issues-v1.md, screen 2). Admins and Engineers: board and list of every issue (Admins
// read-only). Everyone else: the issues they raised. Rows come from lib/data, already scoped to the user.
export const metadata: Metadata = { title: 'Issues' }
export const dynamic = 'force-dynamic'
// The issue actions run here, and their Teams cards (after()) share this limit.
export const maxDuration = 60

type Params = Record<string, string | string[] | undefined>

export default async function IssuesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser()
  const all = canSeeAllIssues(user)
  const filters = parseIssueFilters(await searchParams, all)
  const now = new Date()
  const rows = await listIssues(user)

  if (!all) {
    return (
      <div className="mx-auto max-w-4xl">
        <PageHeader
          title="My issues"
          description="Bugs, ideas and questions you sent about Shadow, and what the Engineer said. To send one, use Report an issue at the top of any page."
        />
        <IssueList rows={rows} now={now} showReporter={false} emptyText="Nothing reported yet. Use Report an issue at the top of any page." />
      </div>
    )
  }

  const filtered = filterIssues(rows, filters)
  const openCount = rows.filter((r) => !isClosed(r.status)).length
  const blockers = rows.filter((r) => !isClosed(r.status) && r.severity === 'blocker').length
  const readOnly = !canEditIssues(user)
  const viewLink = (view: 'board' | 'list', label: string) => {
    const active = filters.view === view
    return (
      <Link
        href={issuesHref({ ...filters, view, status: view === 'board' ? 'open' : filters.status })}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'inline-flex h-8 items-center rounded-md px-3 text-[13px] transition-colors',
          active ? 'bg-card font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {label}
      </Link>
    )
  }

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Issues"
        description={
          <>
            Bugs, ideas and questions about Shadow from the team. <span className="font-mono tabular-nums">{openCount}</span> open
            {blockers > 0 && (
              <>
                , <span className="font-mono text-destructive tabular-nums">{blockers}</span> {blockers === 1 ? 'blocker' : 'blockers'}
              </>
            )}
            .
          </>
        }
        action={
          readOnly ? (
            <span
              className="inline-flex items-center rounded-md bg-secondary px-2.5 py-1 text-xs font-medium text-muted-foreground"
              title="Only the Engineer can change issues."
            >
              Read only
            </span>
          ) : undefined
        }
      />

      <div className="anim-rise mb-3 flex flex-wrap items-center gap-3">
        <nav aria-label="Issues view" className="inline-flex rounded-lg bg-secondary p-0.5">
          {viewLink('board', 'Board')}
          {viewLink('list', 'List')}
        </nav>
        {filters.view === 'board' && (
          <Link href={issuesHref({ ...filters, view: 'list', status: 'closed' })} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
            Closed issues (Won&apos;t do, Duplicate, older Done)
          </Link>
        )}
      </div>

      <IssueFiltersForm filters={filters} reporters={reporterOptions(rows)} />

      {filters.view === 'board' ? (
        <IssueBoard columns={boardColumns(filtered, now)} now={now} />
      ) : (
        <IssueList
          rows={filtered.filter((r) => matchesStatus(r.status, filters.status))}
          now={now}
          showReporter
          emptyText={rows.length === 0 ? 'No issues yet.' : 'No issues match these filters.'}
        />
      )}
    </div>
  )
}
