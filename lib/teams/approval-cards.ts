import 'server-only'
import type { ApprovalCard } from '@/lib/touches/nudge-approval'
import type { ApprovalCards, ApprovalView } from '@/lib/touches/nudge-job'
import { approvalCard, cardAttachment } from './cards'
import { defaultConnector } from './connector'
import { siteUrl } from './env'
import { appUserByEmail } from './identity'
import { loadRoutes, type Routes, type RoutingDeps } from './routing'
import { supabaseTeamsStore } from './store'
import type { ResolveUser, TeamsConnector } from './types'

// The Teams side of "may Shadow send this reminder?" (specs/followup-approval.md): posts the card to the client's senior
// accountant and interns, and updates every copy. The clicks are handled in bot.ts (handleApprovalAction).

export type ApprovalCardsDeps = {
  store?: RoutingDeps['store']
  resolveUser?: ResolveUser
  /** null: the bot is not configured. Omitted: defaultConnector(). */
  connector?: TeamsConnector | null
  siteUrl?: string
  now?: () => Date
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function teamsApprovalCards(deps: ApprovalCardsDeps = {}): ApprovalCards {
  const connector = (): TeamsConnector | null => ('connector' in deps ? (deps.connector ?? null) : defaultConnector())
  const required = (): TeamsConnector => {
    const c = connector()
    if (!c) throw new Error('the Teams bot is not configured')
    return c
  }
  const build = (v: Parameters<typeof approvalCard>[0]) =>
    cardAttachment(approvalCard(v, { siteUrl: deps.siteUrl ?? siteUrl(), now: (deps.now ?? (() => new Date()))() }))
  // One lookup per run: this object is made for each job run.
  let routes: Promise<Routes> | null = null
  const getRoutes = () => {
    if (!routes) {
      routes = loadRoutes({ store: deps.store ?? supabaseTeamsStore(), resolveUser: deps.resolveUser ?? appUserByEmail })
      routes.catch(() => {
        routes = null
      })
    }
    return routes
  }

  return {
    check() {
      return connector() ? null : 'the Teams bot is not configured (TEAMS_BOT_*)'
    },

    async post(v) {
      const c = required()
      const r = await getRoutes()
      const targets = [r.accountant(v.vaId), ...r.interns(v.approval.clientId)].filter(
        (x, i, all): x is NonNullable<typeof x> => !!x && all.findIndex((y) => y?.id === x.id) === i,
      )
      const errors: string[] = r.lookupFailed ? ['a Teams role lookup failed, someone may not have got the card'] : []
      const activity = build(v)
      const results = await Promise.allSettled(targets.map((t) => c.send(t.serviceUrl, t.id, activity)))
      const cards: ApprovalCard[] = []
      results.forEach((x, i) => {
        if (x.status === 'rejected') errors.push(message(x.reason))
        else if (!x.value.id) errors.push('Teams gave no message id, this card cannot be updated')
        else cards.push({ serviceUrl: targets[i].serviceUrl, conversationId: targets[i].id, activityId: x.value.id })
      })
      return { cards, errors }
    },

    async update(v) {
      const c = required()
      const activity = build(v)
      const results = await Promise.allSettled(v.approval.cards.map((x) => c.update(x.serviceUrl, x.conversationId, x.activityId, activity)))
      return results.flatMap((x) => (x.status === 'rejected' ? [message(x.reason)] : []))
    },
  }
}

/** After an answer on the client page: shows the new state on the Teams copies. Best effort, the answer is already saved. */
export async function showOnTeamsCards(views: ApprovalView[]): Promise<void> {
  const cards = teamsApprovalCards()
  for (const v of views) {
    if (v.approval.cards.length === 0) continue
    try {
      for (const f of await cards.update(v)) console.error('[approval card] update failed:', f)
    } catch (e) {
      console.error('[approval card] update failed:', e instanceof Error ? e.message : String(e))
    }
  }
}
