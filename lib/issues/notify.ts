import 'server-only'
import { cardAttachment, issueUpdateCard, newIssueCard, type IssueUpdate } from '@/lib/teams/cards'
import { defaultConnector } from '@/lib/teams/connector'
import { siteUrl as defaultSiteUrl } from '@/lib/teams/env'
import { appUserByEmail } from '@/lib/teams/identity'
import { loadRoutes, type RoutingDeps } from '@/lib/teams/routing'
import { supabaseTeamsStore } from '@/lib/teams/store'
import type { AdaptiveCard, DeliveryTarget, ResolveUser, TeamsConnector } from '@/lib/teams/types'
import { CLOSED_STATUSES, issueKey, type ActivityEntry, type IssueRow, type IssueStatus } from './types'

// Teams cards for Shadow Issues (specs/shadow-issues-v1.md, Notifications). Sent right after the write, best effort:
// a failed send is logged and never fails the create, save or comment. 1:1 chats only (lib/teams/routing.ts), never a
// channel, and never to the person who made the change.
//
//   new issue                        -> every Engineer
//   moved to Done, Won't do or Dup.  -> the reporter, with the latest note (and its author) since the last status
//                                       change; also when moved between two of these (Done to Won't do)
//   comment by anyone but reporter   -> the reporter
//   comment by the reporter          -> every Engineer (so a reply is not lost)
//
// Priority, assignee and duplicate-link changes send nothing (noise).

export type IssueNotice = { to: 'engineers' | 'reporter'; card: AdaptiveCard; what: string }

const norm = (email: string) => email.trim().toLowerCase()
const isClosedStatus = (s: string | null | undefined): s is (typeof CLOSED_STATUSES)[number] =>
  !!s && (CLOSED_STATUSES as readonly string[]).includes(s)

/** The activity entries one write added: the ones stamped with that write's time. */
export function entriesAt(issue: Pick<IssueRow, 'activity'>, at: Date): ActivityEntry[] {
  const iso = at.toISOString()
  return issue.activity.filter((e) => e.at === iso)
}

/** The latest comment by someone other than the reporter, written after the last status change before `added`. */
function latestNote(issue: IssueRow, added: readonly ActivityEntry[]): ActivityEntry | null {
  const reporter = norm(issue.reporter_email)
  const earlier = issue.activity.filter((e) => !added.includes(e))
  for (let i = earlier.length - 1; i >= 0; i--) {
    const e = earlier[i]
    if (e.kind === 'status') return null
    if (e.kind === 'comment' && norm(e.by) !== reporter && e.text) return e
  }
  return null
}

/** Which cards a write sends. Pure. `added` are the activity entries that write added. */
export function planIssueNotices(issue: IssueRow, added: readonly ActivityEntry[], siteUrl: string): IssueNotice[] {
  const reporter = norm(issue.reporter_email)
  const key = issueKey(issue.number)
  const out: IssueNotice[] = []
  const update = (u: IssueUpdate) => issueUpdateCard(issue, u, { siteUrl })
  for (const e of added) {
    const byReporter = norm(e.by) === reporter
    if (e.kind === 'created') {
      out.push({ to: 'engineers', card: newIssueCard(issue, { siteUrl }), what: `${key} raised` })
    } else if (e.kind === 'status' && isClosedStatus(e.to) && e.from !== e.to && !byReporter) {
      const note = added.find((x) => x.kind === 'comment' && x.text) ?? latestNote(issue, added)
      const status = e.to as Extract<IssueStatus, 'done' | 'wont_do' | 'duplicate'>
      out.push({
        to: 'reporter',
        card: update({ kind: 'closed', status, duplicateOf: issue.duplicate_of, by: e.byName, note: note?.text ?? null, noteBy: note?.byName ?? null }),
        what: `${key} closed`,
      })
    } else if (e.kind === 'comment' && e.text) {
      out.push(
        byReporter
          ? { to: 'engineers', card: update({ kind: 'reply', by: e.byName, note: e.text }), what: `${key} reply` }
          : { to: 'reporter', card: update({ kind: 'comment', by: e.byName, note: e.text }), what: `${key} comment` },
      )
    }
  }
  return out
}

export type IssueNotifyDeps = {
  store?: RoutingDeps['store']
  resolveUser?: ResolveUser
  /** null: the bot is not configured. Omitted: defaultConnector(). */
  connector?: TeamsConnector | null
  siteUrl?: string
}

export type IssueNotifyResult = { sent: string[]; skipped: string[] }

/**
 * Sends the cards for one write. Never throws: everything that goes wrong is logged and listed in `skipped`.
 * The person who made the change never gets a card about it.
 */
export async function notifyIssue(issue: IssueRow, added: readonly ActivityEntry[], deps: IssueNotifyDeps = {}): Promise<IssueNotifyResult> {
  const result: IssueNotifyResult = { sent: [], skipped: [] }
  try {
    const notices = planIssueNotices(issue, added, deps.siteUrl ?? defaultSiteUrl())
    if (notices.length === 0) return result
    const connector = 'connector' in deps ? (deps.connector ?? null) : defaultConnector()
    if (!connector) {
      result.skipped.push(...notices.map((n) => `${n.what}: the Teams bot is not configured`))
      return result
    }
    const actors = new Set(added.map((e) => norm(e.by)))
    const reporter = norm(issue.reporter_email)
    // Cards for the reporter alone need only the reporter's chat looked up, not every stored chat.
    const store = deps.store ?? supabaseTeamsStore()
    const onlyReporter = notices.every((x) => x.to === 'reporter')
    const narrowed: RoutingDeps['store'] = onlyReporter
      ? { ...store, personalChats: async () => Object.fromEntries(Object.entries(await store.personalChats()).filter(([email]) => norm(email) === reporter)) }
      : store
    const routes = await loadRoutes({ store: narrowed, resolveUser: deps.resolveUser ?? appUserByEmail })

    const sends: { what: string; target: DeliveryTarget; card: AdaptiveCard }[] = []
    for (const n of notices) {
      let targets: DeliveryTarget[]
      if (n.to === 'engineers') {
        const actorTargets = new Set([...actors].map((a) => routes.person(a)?.id).filter(Boolean))
        targets = routes.engineers().filter((t) => !actorTargets.has(t.id))
      } else {
        const own = actors.has(reporter) ? null : routes.person(reporter)
        targets = own ? [own] : []
      }
      if (targets.length === 0) {
        const why = routes.lookupFailed ? 'a Teams role lookup failed' : 'no 1:1 chat with Shadow'
        result.skipped.push(`${n.what} (${n.to}): ${why}`)
        continue
      }
      for (const target of targets) sends.push({ what: n.what, target, card: n.card })
    }

    const settled = await Promise.allSettled(sends.map((s) => connector.send(s.target.serviceUrl, s.target.id, cardAttachment(s.card))))
    settled.forEach((r, i) => {
      const label = `${sends[i].what} to ${sends[i].target.name ?? 'a chat'}`
      if (r.status === 'fulfilled') result.sent.push(label)
      else result.skipped.push(`${label}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`)
    })
  } catch (e) {
    result.skipped.push(`issue cards: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (result.skipped.length) console.warn('[issues] Teams cards not sent', result.skipped)
  return result
}
