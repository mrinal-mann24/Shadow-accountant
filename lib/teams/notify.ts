import 'server-only'
import type { JobResult } from '@/lib/jobs/guard'
import { appTimezone } from '@/lib/env'
import { istDate } from '@/lib/followups/dates'
import { businessMinutesBetween, businessWindowStart, inBusinessHours } from '@/lib/metrics/business-time'
import { createAdminSupabase } from '@/lib/supabase/admin'
import { cardAttachment, escalationCard, reminderCard, ticketCard } from './cards'
import { defaultConnector } from './connector'
import { siteUrl as defaultSiteUrl } from './env'
import { appUserForCards } from './identity'
import { loadRoutes } from './routing'
import { supabaseTeamsStore } from './store'
import type { ClosedBy } from '@/lib/data/types'
import { isSerious, supabaseNotifyReads, type CallRequest, type NotifyReads, type PilotClient } from './notify-store'
import type {
  AdaptiveCard,
  CardHandled,
  DeliveryTarget,
  NotificationAction,
  NotificationKind,
  NotificationRow,
  ResolveUser,
  TeamsConnector,
  TeamsStore,
  TicketForCard,
} from './types'

// teams-notify job (cron every 5 minutes). Posts cards into each person's 1:1 chat with Shadow. New tickets and
// reminders for client messages waiting on a reply go to the client's interns first; still waiting after
// ESCALATE_AFTER_MINUTES goes to the senior accountant. With no intern in Teams the senior gets all of them; with no
// senior either, the Admins do (specs/pilot-changes-2026-12-03.md, part 2). Cards go out only in business hours (Mon to
// Sat 10:00 to 19:00); a client who only sent a file or an update is not sent to the senior; a serious ticket is
// repeated once a day until someone replies (specs/teams-cards-less-noise.md). A client asking for a call is an urgent
// card, sent at once to the interns and to the senior, each with its own claim (specs/call-requests.md). Every card is claimed in teams_notifications before it is sent, so two overlapping runs never send
// the same card twice; a failed send releases its claim so the next run retries it.
//
// Claim before send, the trade-off: a missed card is preferred over a duplicate.
//   * A crash (or a timeout of the whole function) between claim and send leaves a row with activity_id null
//     and no card in Teams. A later run retries it once the row is older than STALE_CLAIM_MS (see staleRefs).
//   * A send whose response fails or times out is released and resent next run, even if Teams did post it,
//     so that card can show up twice.
//   * A send that worked but whose activity id could not be saved also leaves activity_id null, so the stale
//     retry can post it a second time (rare: the save is one update right after the send).

export const JOB = 'teams-notify'
/** Business minutes a client message may wait before the first line (interns, else the senior) gets a reminder. */
export const REMIND_AFTER_MINUTES = 60
/** Business minutes a client message may wait before the senior accountant gets an escalation. */
export const ESCALATE_AFTER_MINUTES = 120
/** Cards sent at most per run. The rest wait for the next run. */
export const MAX_SENDS_PER_RUN = 25
/** Only tickets created in the last this many business minutes get a "new" card, so one made at night gets it at 10:00. */
export const NEW_WINDOW_MINUTES = 2 * 60
/** Its opening message may be this old when it is created, so the 30-day history backfill never floods Teams. */
export const OPENED_WINDOW_MS = 22 * 60 * 60_000
/** Waiting tickets are looked at only when the last client message is this recent. */
export const WAITING_WINDOW_MS = 7 * 24 * 60 * 60_000
/** A claimed ticket / reminder / escalation row still without an activity id this long after sent_at is a lost send. */
export const STALE_CLAIM_MS = 15 * 60_000
/** Cards of tickets closed this recently (outside Teams) are updated to "closed". */
export const CLOSED_CARDS_WINDOW_MS = 7 * 24 * 60 * 60_000
/** Closed-ticket cards updated at most per run. The rest wait for the next run. */
export const MAX_UPDATES_PER_RUN = 25
/** Clicks that mean someone is on it: no more reminders or escalations until the client writes again. */
const HANDLED_ACTIONS: ReadonlySet<NotificationAction> = new Set(['started', 'closed', 'not_ticket', 'reassigned'])

export const NO_CHANNELS_ERROR = 'Nobody has opened the Shadow chat in Teams yet (and no channels are linked), so no cards were sent.'
export const CLOSED_HOURS_NOTE = 'Cards go out Monday to Saturday, 10:00 to 19:00. They wait for the next run in those hours.'
export const NO_CONNECTOR_ERROR = 'TEAMS_BOT_APP_ID / TEAMS_BOT_APP_PASSWORD / TEAMS_BOT_TENANT_ID are not set'

export type NotifyDeps = {
  store?: TeamsStore
  reads?: NotifyReads
  /** null means the bot env is not set. */
  connector?: TeamsConnector | null
  siteUrl?: string
  timezone?: string
  /** Role lookup for the stored 1:1 chats (default: lib/teams/identity appUserForCards). */
  resolveUser?: ResolveUser
}

type PlannedCard = {
  kind: NotificationKind
  /** teams_notifications ref_ids this card claims. */
  refs: string[]
  clientId: string
  clientName: string
  /** The client's interns, the senior accountant, or every escalation chat. */
  targets: DeliveryTarget[]
  /** Builds the card from the refs this run managed to claim. */
  build: (claimed: string[]) => AdaptiveCard
  /** Refs whose earlier claim looks lost (no activity id after STALE_CLAIM_MS), with the sent_at seen. */
  stale?: Map<string, string>
  /**
   * An urgent call card that also stands for the ticket's own card, so that one is not sent as well. Claimed only when
   * the main ref was claimed. sentAt: its earlier claim looks lost.
   */
  ticketRef?: { ref: string; sentAt?: string }
}

export type CardOutcome = {
  kind: NotificationKind
  ref: string
  channel: string
  client: string
  status: 'would_send' | 'sent' | 'already_sent' | 'failed' | 'deferred'
  /** A retry of a claim that never got an activity id. */
  retry?: true
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export async function runTeamsNotifyJob(o: { write: boolean; now: Date }, deps: NotifyDeps = {}): Promise<JobResult> {
  const result: JobResult = { job: JOB, dryRun: !o.write, processed: 0, written: 0, errors: [] }
  const connector = 'connector' in deps ? (deps.connector ?? null) : defaultConnector()
  if (o.write && !connector) {
    result.errors.push(NO_CONNECTOR_ERROR)
    result.fatal = true
    return result
  }
  const store = deps.store ?? supabaseTeamsStore()
  const reads = deps.reads ?? supabaseNotifyReads(createAdminSupabase())
  const site = deps.siteUrl ?? defaultSiteUrl()
  const tz = deps.timezone ?? appTimezone()
  const nowMs = o.now.getTime()
  const iso = (ms: number) => new Date(ms).toISOString()

  const clients = await reads.pilotClients()
  if (!clients.length) {
    result.details = { clients: 0, cards: [] }
    return result
  }
  // Non-fatal notes (a read hit its row limit). In details, not errors, so the cron does not answer 500.
  const warnings: string[] = []
  const warn = (line: string) => {
    warnings.push(line)
  }

  // 0. Cards of tickets closed outside Teams (ticket council or Shadow) lose their buttons. Runs every time, even when
  // nothing new is found below.
  const closedCards = await refreshClosedCards(
    { write: o.write, nowMs, tz, site, clients, warn },
    { reads, store, connector, errors: result.errors },
  )
  result.written += closedCards.filter((c) => c.status === 'updated').length
  const closedDetail = () => (closedCards.length ? { closedCards } : {})
  const warningsDetail = () => (warnings.length ? { warnings } : {})
  if (!inBusinessHours(o.now, tz)) {
    result.details = { clients: clients.length, cards: [], note: CLOSED_HOURS_NOTE, ...closedDetail(), ...warningsDetail() }
    return result
  }
  const createdSince = businessWindowStart(o.now, NEW_WINDOW_MINUTES, tz).getTime()
  const [fresh, recent, serious, calls] = await Promise.all([
    reads.newTickets(clients, { createdSince: iso(createdSince), openedSince: iso(createdSince - OPENED_WINDOW_MS), warn }),
    reads.waitingTickets(clients, { lastMessageSince: iso(nowMs - WAITING_WINDOW_MS), warn }),
    reads.seriousTickets(clients, { warn }),
    // After NEW_WINDOW_MINUTES the ordinary reminder and escalation have taken over.
    reads.callRequests(clients, { lastMessageSince: iso(createdSince), warn }).catch((e): CallRequest[] => {
      warn(`call requests could not be read, urgent cards wait for the next run: ${message(e)}`)
      return []
    }),
  ])
  const recentIds = new Set(recent.map((t) => t.id))
  const waiting = [...recent, ...serious.filter((t) => !recentIds.has(t.id))]
  result.processed = fresh.length + waiting.length
  const found = { newTickets: fresh.length, waitingTickets: waiting.length }
  // Nothing new and nothing waiting: skip the role lookups (they cost a few reads per stored chat).
  if (result.processed === 0 && !calls.length) {
    result.details = { clients: clients.length, found, cards: [], ...closedDetail(), ...warningsDetail() }
    return result
  }

  const routes = await loadRoutes({ store, resolveUser: deps.resolveUser ?? appUserForCards })
  for (const s of routes.skipped) warn(`Teams 1:1 chat skipped: ${s}`)
  if (!routes.any) {
    // Not an error: until someone opens Shadow every 5-minute run would otherwise show as a failure (500).
    result.details = { clients: clients.length, found, cards: [], note: NO_CHANNELS_ERROR, ...closedDetail(), ...warningsDetail() }
    return result
  }

  // Routing: interns first (or straight to the senior for an escalation), then the senior accountant's 1:1 chat or
  // linked channel, else the escalation chats with one error line per accountant who has not opened Shadow yet.
  // team: the card is for the client's own people, not the Admins (it decides the buttons).
  const unlinked = new Map<string, { name: string; count: number }>()
  const held: string[] = []
  const routeTo = (who: 'first' | 'senior', t: TicketForCard): { targets: DeliveryTarget[]; team: boolean } | 'held' => {
    const { vaId, vaName, clientName: client } = t
    const senior = routes.accountant(vaId)
    const own = who === 'first' ? routes.firstLine(t.clientId, vaId) : senior ? [senior] : []
    const wait = who === 'first' && routes.internsUnknown(t.clientId) // may be an intern's card: not to the senior yet
    if (own.length && !wait) return { targets: own, team: true }
    // A role lookup failed: the missing route may be this accountant's own chat. Wait for the next run (no claim).
    if (wait || (vaId && routes.lookupFailed)) {
      held.push(`${vaName ?? vaId}: ${client}`)
      return 'held'
    }
    const key = vaId ?? `(no accountant) ${client}`
    const entry = unlinked.get(key) ?? { name: vaId ? `${vaName ?? vaId} (${vaId})` : `no accountant for ${client}`, count: 0 }
    entry.count++
    unlinked.set(key, entry)
    return { targets: routes.escalations(), team: false }
  }
  const unroutable: string[] = []

  const plan: PlannedCard[] = []
  /** Calls the client is waiting for. Sent before every other card, so the limit per run never delays them. */
  const urgent: PlannedCard[] = []
  const rows = rowReader(store)

  // 1. New tickets.
  const sentTickets = await store.sentRefs('ticket', fresh.map((t) => t.id))
  const staleTickets = await staleRefs(rows, 'ticket', [...sentTickets], nowMs)
  const unsent = fresh.filter((t) => !sentTickets.has(t.id) || staleTickets.has(t.id))

  // 1a. A client asking for a call: one red card per request to the interns and one to the senior, each claimed on its
  // own ref ("#call"), so a failure or a wait on one side never costs the other its card. When the ticket's own card has
  // not gone out yet, the first of the two stands for it.
  let accountants: { vaId: string; name: string }[] | null = null
  const accountantList = async () => (accountants ??= (await store.accountants()).map((a) => ({ vaId: a.vaId, name: a.name })))
  const urgentTickets = new Set<string>()
  for (const { ticket: t, at } of calls) {
    const ref = `${t.id}@${new Date(at).toISOString()}#call`
    const waitingMinutes = Math.floor(businessMinutesBetween(new Date(at), o.now, tz))
    const withInterns = routes.interns(t.clientId).length > 0 || routes.internsUnknown(t.clientId)
    for (const kind of withInterns ? (['reminder', 'escalation'] as const) : (['escalation'] as const)) {
      const row = await rows(kind, ref)
      if (row && !isStale(row, nowMs)) continue
      const isTicketCard = unsent.some((f) => f.id === t.id) && (kind === 'reminder' || !withInterns)
      if (isTicketCard) urgentTickets.add(t.id)
      const to = routeTo(kind === 'reminder' ? 'first' : 'senior', t)
      if (to === 'held') continue // a role lookup failed: this card waits for the next run
      if (!to.targets.length) {
        unroutable.push(`call request ${ref} (${t.clientName})`)
        continue
      }
      const list = kind === 'escalation' ? await accountantList() : []
      urgent.push({
        kind,
        refs: [ref],
        clientId: t.clientId,
        clientName: t.clientName,
        targets: to.targets,
        build: () => {
          if (isTicketCard) return ticketCard(t, { siteUrl: site, team: to.team, urgent: true })
          const card = { siteUrl: site, waitingMinutes, ref, team: to.team, urgent: true }
          return kind === 'reminder' ? reminderCard(t, card) : escalationCard(t, { ...card, accountants: list })
        },
        stale: row ? new Map([[ref, row.sent_at]]) : undefined,
        ...(isTicketCard ? { ticketRef: { ref: t.id, sentAt: staleTickets.get(t.id) } } : {}),
      })
    }
  }

  for (const t of unsent) {
    if (urgentTickets.has(t.id)) continue
    const to = routeTo('first', t)
    if (to === 'held') continue // a role lookup failed: this card waits for the next run
    if (!to.targets.length) {
      unroutable.push(`ticket ${t.id} (${t.clientName})`)
      continue
    }
    plan.push({
      kind: 'ticket',
      refs: [t.id],
      clientId: t.clientId,
      clientName: t.clientName,
      targets: to.targets,
      build: () => ticketCard(t, { siteUrl: site, team: to.team }),
      stale: pick(staleTickets, t.id),
    })
  }

  // 2. Client messages waiting on a reply (business minutes, Mon to Sat 10:00 to 19:00). A team reply the council has
  // not read yet (it runs every 15 minutes) also holds the reminder; see NotifyReads.repliedTickets.
  const overdue = waiting
    .map((t) => ({ t, minutes: businessMinutesBetween(new Date(t.lastMessageAt), o.now, tz), ref: waitRef(t) }))
    .filter((w) => w.minutes >= REMIND_AFTER_MINUTES)
  const answered = overdue.length ? await reads.repliedTickets(overdue.map((w) => w.t)) : new Set<string>()
  const due = overdue.filter((w) => !answered.has(w.t.id))
  // A serious ticket already escalated on an earlier day (or too old for the normal cards) is repeated once a day,
  // until anyone on our team writes in the group or the ticket is closed. A Start click does not stop it.
  const today = istDate(o.now.toISOString())
  const repeats = new Map<string, string>()
  for (const w of due) {
    if (!isSerious(w.t)) continue
    const first = await rows('escalation', w.ref)
    if (!recentIds.has(w.t.id) || (first && istDate(first.sent_at) < today)) repeats.set(w.ref, `${w.ref}#${today}`)
  }
  const repeated = due.filter((w) => repeats.has(w.ref)).map((w) => w.t)
  let wroteSince = new Set<string>()
  try {
    if (repeated.length) wroteSince = await reads.teamWroteSince(repeated)
  } catch (e) {
    // Not known whether we replied: the daily repeats wait for the next run, every other card goes out.
    warn(`team replies could not be read, daily repeats wait for the next run: ${message(e)}`)
    wroteSince = new Set(repeated.map((t) => t.id))
  }
  const noReplyNeeded: string[] = []
  const refs = due.map((w) => w.ref)
  const [sentReminders, sentEscalations] = await Promise.all([
    store.sentRefs('reminder', refs),
    store.sentRefs('escalation', refs),
  ])
  const escalationDue = new Set(due.filter((w) => w.minutes >= ESCALATE_AFTER_MINUTES).map((w) => w.ref))
  const [staleReminders, staleEscalations] = await Promise.all([
    staleRefs(rows, 'reminder', [...sentReminders], nowMs),
    staleRefs(rows, 'escalation', [...sentEscalations].filter((r) => escalationDue.has(r)), nowMs),
  ])
  const planEscalation = async (w: (typeof due)[number], ref: string, stale: Map<string, string> | undefined, repeat: boolean) => {
    const to = routeTo('senior', w.t)
    if (to === 'held') return // A role lookup failed: this card waits for the next run.
    if (!to.targets.length) {
      unroutable.push(`escalation ${ref} (${w.t.clientName})`)
      return
    }
    const list = await accountantList()
    const waitingMinutes = Math.floor(w.minutes)
    plan.push({
      kind: 'escalation',
      refs: [ref],
      clientId: w.t.clientId,
      clientName: w.t.clientName,
      targets: to.targets,
      build: () => escalationCard(w.t, { siteUrl: site, waitingMinutes, ref, accountants: list, team: to.team, repeat }),
      stale,
    })
  }
  for (const w of due) {
    const repeatRef = repeats.get(w.ref)
    if (repeatRef) {
      if (wroteSince.has(w.t.id)) continue
      const row = await rows('escalation', repeatRef)
      if (!row || isStale(row, nowMs)) await planEscalation(w, repeatRef, row ? new Map([[repeatRef, row.sent_at]]) : undefined, true)
      continue
    }
    // With no intern in Teams the reminder and the escalation reach the same person: once it is due, the escalation is enough.
    const onlyEscalation = escalationDue.has(w.ref) && !routes.interns(w.t.clientId).length
    let needReminder = !onlyEscalation && (!sentReminders.has(w.ref) || staleReminders.has(w.ref))
    let needEscalation = escalationDue.has(w.ref) && (!sentEscalations.has(w.ref) || staleEscalations.has(w.ref))
    if (!needReminder && !needEscalation) continue
    if (await handledSince(rows, w.t, w.ref)) {
      if (!isSerious(w.t)) continue
      needReminder = false // someone is on it, but the senior still hears about an unhappy client
    }
    // The client only sent a file or an update: the interns still hear once (someone must open the file), the senior does not.
    if (!isSerious(w.t) && (needEscalation || !routes.interns(w.t.clientId).length) && (await informsOnly(reads, w.t, warn))) {
      noReplyNeeded.push(`${w.ref} (${w.t.clientName})`)
      needEscalation = false
      if (!routes.interns(w.t.clientId).length && !routes.internsUnknown(w.t.clientId)) needReminder = false
    }
    const waitingMinutes = Math.floor(w.minutes)
    if (needEscalation) await planEscalation(w, w.ref, pick(staleEscalations, w.ref), false)
    if (needReminder) {
      const to = routeTo('first', w.t)
      if (to === 'held') {
        // A role lookup failed: this card waits for the next run.
      } else if (!to.targets.length) {
        unroutable.push(`reminder ${w.ref} (${w.t.clientName})`)
      } else {
        plan.push({
          kind: 'reminder',
          refs: [w.ref],
          clientId: w.t.clientId,
          clientName: w.t.clientName,
          targets: to.targets,
          build: () => reminderCard(w.t, { siteUrl: site, waitingMinutes, ref: w.ref, team: to.team }),
          stale: pick(staleReminders, w.ref),
        })
      }
    }
  }

  for (const [, u] of unlinked) {
    result.errors.push(`Accountant ${u.name} has not opened Shadow in Teams: ${u.count} card(s) sent to the escalation chats instead.`)
  }
  if (unroutable.length) {
    result.errors.push(`Nowhere to send in Teams (the person must open the Shadow chat once): ${unroutable.join('; ')}`)
  }

  // 3. Send, at most MAX_SENDS_PER_RUN cards.
  const cards: CardOutcome[] = []
  const deferred: CardOutcome[] = []
  let attempts = 0
  for (const p of [...urgent, ...plan]) {
    const outcome: CardOutcome = {
      kind: p.kind,
      ref: p.refs.join(','),
      channel: p.targets.map((t) => t.name ?? t.id).join(', '),
      client: p.clientName,
      status: 'would_send',
    }
    if (p.stale) outcome.retry = true
    if (attempts >= MAX_SENDS_PER_RUN) {
      outcome.status = 'deferred'
      deferred.push(outcome)
      continue
    }
    if (!o.write) {
      attempts++
      cards.push(outcome)
      continue
    }
    outcome.status = await sendOne(p, store, connector!, result.errors, nowMs, () => attempts++)
    if (outcome.status === 'sent') result.written++
    cards.push(outcome)
  }

  result.details = {
    clients: clients.length,
    found,
    cards,
    deferred: deferred.length ? { count: deferred.length, cards: deferred } : undefined,
    ...(noReplyNeeded.length ? { noReplyNeeded } : {}),
    ...(held.length ? { held: { reason: 'a Teams role lookup failed; retried next run', cards: held } } : {}),
    ...closedDetail(),
    ...warningsDetail(),
  }
  return result
}

export type ClosedCardOutcome = {
  kind: NotificationKind
  ref: string
  client: string
  closedBy: ClosedBy
  status: 'would_update' | 'updated' | 'failed' | 'deferred'
}

/** Line under "Closed by ..." on a card whose ticket was closed outside Teams. */
export function closedCardHandled(closedBy: ClosedBy, closedAt: string): CardHandled {
  return closedBy === 'ai'
    ? { action: 'closed', by: 'Shadow (automatically)', at: closedAt, note: 'The ticket was closed automatically. Nothing more to do here.' }
    : { action: 'closed', by: 'the team in Shadow', at: closedAt, note: 'The ticket was closed in Shadow.' }
}

/**
 * Updates the live card (the copy whose activity id is saved) of every ticket closed outside Teams in the last
 * CLOSED_CARDS_WINDOW_MS: same card, no buttons, "Closed by Shadow (automatically)" or "Closed by the team in
 * Shadow". Then records action 'closed' on its row so it is never updated again. Write runs only; a dry run lists
 * what it would update. Other copies (one per intern or Admin) keep their buttons, as after a click; a click
 * on them is refused as already closed.
 */
async function refreshClosedCards(
  o: { write: boolean; nowMs: number; tz: string; site: string; clients: PilotClient[]; warn: (line: string) => void },
  d: { reads: NotifyReads; store: TeamsStore; connector: TeamsConnector | null; errors: string[] },
): Promise<ClosedCardOutcome[]> {
  const live = await d.reads.closedTicketCards(o.clients, { closedSince: new Date(o.nowMs - CLOSED_CARDS_WINDOW_MS).toISOString(), warn: o.warn })
  if (!live.length) return []

  let serviceUrlFor: ((channelId: string) => string | null) | null = null
  let accountants: { vaId: string; name: string }[] | null = null
  const out: ClosedCardOutcome[] = []
  let updates = 0
  for (const c of live) {
    const outcome: ClosedCardOutcome = { kind: c.kind, ref: c.refId, client: c.ticket.clientName, closedBy: c.closedBy, status: 'would_update' }
    out.push(outcome)
    if (updates >= MAX_UPDATES_PER_RUN) {
      outcome.status = 'deferred'
      continue
    }
    updates++
    if (!o.write || !d.connector) continue
    try {
      if (!serviceUrlFor) {
        const [chats, channels] = await Promise.all([d.store.personalChats(), d.store.channels()])
        const byChat = new Map(Object.values(chats).map((p) => [p.conversationId, p.serviceUrl]))
        const fallback = channels?.serviceUrl ?? Object.values(chats)[0]?.serviceUrl ?? null
        serviceUrlFor = (id) => byChat.get(id) ?? fallback
      }
      const url = serviceUrlFor(c.channelId)
      if (!url) throw new Error('no Teams service URL is saved for this chat')
      // An urgent call card that was also the ticket's own card has two rows for one card. The ticket row looks after
      // it (its click, or its own update here), so "Closed by <person>" is never overwritten.
      if (c.refId.endsWith('#call') && (await d.store.get('ticket', c.ticket.id))?.activity_id === c.activityId) {
        await d.store.recordAction(c.kind, c.refId, 'closed', c.closedBy === 'ai' ? 'shadow-ai' : 'shadow', new Date(o.nowMs).toISOString())
        outcome.status = 'updated'
        continue
      }
      const handled = closedCardHandled(c.closedBy, c.closedAt)
      // '<ticket>@<message time>' or, for a daily repeat, '<ticket>@<message time>#<day>'.
      const waitedFrom = c.refId.includes('@') ? c.refId.slice(c.refId.indexOf('@') + 1).split('#')[0] : c.ticket.lastMessageAt
      const waitingMinutes = Math.max(0, Math.floor(businessMinutesBetween(new Date(waitedFrom), new Date(c.closedAt), o.tz)))
      let card: AdaptiveCard
      if (c.kind === 'ticket') card = ticketCard(c.ticket, { siteUrl: o.site, handled })
      else if (c.kind === 'reminder') card = reminderCard(c.ticket, { siteUrl: o.site, waitingMinutes, ref: c.refId, handled })
      else {
        accountants ??= (await d.store.accountants()).map((a) => ({ vaId: a.vaId, name: a.name }))
        card = escalationCard(c.ticket, { siteUrl: o.site, waitingMinutes, ref: c.refId, accountants, handled })
      }
      await d.connector.update(url, c.channelId, c.activityId, cardAttachment(card))
      await d.store.recordAction(c.kind, c.refId, 'closed', c.closedBy === 'ai' ? 'shadow-ai' : 'shadow', new Date(o.nowMs).toISOString())
      outcome.status = 'updated'
    } catch (e) {
      outcome.status = 'failed'
      d.errors.push(`closed card ${c.kind} ${c.refId} (${c.ticket.clientName}): ${message(e)}`)
    }
  }
  return out
}

/** One reminder / escalation per client message: the ref changes when the client writes again. */
function waitRef(t: TicketForCard): string {
  return `${t.id}@${new Date(t.lastMessageAt).toISOString()}`
}

/** noReplyNeeded for one ticket. A failed read counts as "needs a reply": an extra card is better than a lost one. */
async function informsOnly(reads: NotifyReads, t: TicketForCard, warn: (line: string) => void): Promise<boolean> {
  try {
    return (await reads.noReplyNeeded([t])).has(t.id)
  } catch (e) {
    warn(`messages of ticket ${t.id} could not be read, its cards go out as usual: ${message(e)}`)
    return false
  }
}

type RowReader = (kind: NotificationKind, ref: string) => Promise<NotificationRow | null>

/** store.get, read once per (kind, ref) per run. */
function rowReader(store: TeamsStore): RowReader {
  const cache = new Map<string, Promise<NotificationRow | null>>()
  return (kind, ref) => {
    const key = `${kind}:${ref}`
    let row = cache.get(key)
    if (!row) {
      row = store.get(kind, ref)
      cache.set(key, row)
    }
    return row
  }
}

function isStale(row: NotificationRow | null, nowMs: number): row is NotificationRow {
  if (!row || row.activity_id !== null || row.action !== null) return false
  const sent = new Date(row.sent_at).getTime()
  return Number.isFinite(sent) && nowMs - sent >= STALE_CLAIM_MS
}

/**
 * Of these already claimed refs, the ones whose claim looks lost: no activity id and no click STALE_CLAIM_MS
 * after sent_at (the run died between claim and send). Maps ref to the sent_at seen, so sendOne can check that
 * no other run re-claimed it before releasing it.
 */
async function staleRefs(rows: RowReader, kind: NotificationKind, refs: string[], nowMs: number): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const CHUNK = 10
  for (let i = 0; i < refs.length; i += CHUNK) {
    const slice = refs.slice(i, i + CHUNK)
    const found = await Promise.all(slice.map((ref) => rows(kind, ref)))
    found.forEach((row, j) => {
      if (isStale(row, nowMs)) out.set(slice[j], row.sent_at)
    })
  }
  return out
}

function pick(stale: Map<string, string>, ref: string): Map<string, string> | undefined {
  const sentAt = stale.get(ref)
  return sentAt === undefined ? undefined : new Map([[ref, sentAt]])
}

/**
 * True when someone already acted after the client's last message, on the ticket card or on this waiting
 * period's reminder or escalation card: started, closed, not a ticket or reassigned (a ping does not count).
 * A later client message (newer last_message_at, so a new ref) re-arms reminders and escalations.
 */
async function handledSince(rows: RowReader, t: TicketForCard, ref: string): Promise<boolean> {
  if (t.status !== 'open') return true
  const last = new Date(t.lastMessageAt).getTime()
  const found = await Promise.all([rows('ticket', t.id), rows('reminder', ref), rows('escalation', ref)])
  return found.some(
    (row) => !!row?.action && !!row.action_at && HANDLED_ACTIONS.has(row.action) && new Date(row.action_at).getTime() >= last,
  )
}

/** One teams_notifications row a card stands for. A grouped follow-up card carries several, of either kind. */
export type CardClaim = { kind: NotificationKind; ref: string }

/**
 * Posts one card to every target (every intern of the client, one 1:1 chat or channel, or every escalation chat). One claim row per ref covers
 * all copies: its channel_id and activity_id are those of the first copy that went out (the copy the bot refreshes
 * after a click; other copies keep their buttons, and a second click on them is refused as already done). When no
 * copy went out the claims are released so the next run retries; when some did, the failures are reported only.
 */
export async function sendToTargets(
  o: {
    claims: CardClaim[]
    /** When the first claim is lost to another run, claim nothing else and send nothing. */
    firstDecides?: boolean
    clientId: string
    label: string
    targets: DeliveryTarget[]
    card: (claimed: string[]) => AdaptiveCard
  },
  store: TeamsStore,
  connector: TeamsConnector,
  errors: string[],
  countAttempt: () => void,
): Promise<'sent' | 'already_sent' | 'failed'> {
  const claimed: CardClaim[] = []
  const what = o.claims.map((c) => `${c.kind} ${c.ref}`).join(', ')
  try {
    for (const c of o.claims) {
      if (await store.claim({ kind: c.kind, ref_id: c.ref, client_id: o.clientId, channel_id: o.targets[0].id })) claimed.push(c)
      else if (o.firstDecides && !claimed.length) return 'already_sent'
    }
    if (!claimed.length) return 'already_sent'
    countAttempt()
    const activity = cardAttachment(o.card(claimed.map((c) => c.ref)))
    let first: { target: DeliveryTarget; id: string } | null = null
    const failures: string[] = []
    for (const target of o.targets) {
      try {
        const sent = await connector.send(target.serviceUrl, target.id, activity)
        first ??= { target, id: sent.id }
      } catch (e) {
        failures.push(o.targets.length > 1 ? `${target.name ?? target.id}: ${message(e)}` : message(e))
      }
    }
    // Nothing went out: one error line, and the claims are released below.
    if (!first) throw new Error(failures.join('; '))
    for (const f of failures) errors.push(`${what} (${o.label}) copy to ${f}`)
    // A card is out: keep the claims even if saving the activity id fails, so it is never sent twice.
    // The claim named the first target; when that copy failed, point the row at the chat that has the card.
    const moveTo = first.target.id === o.targets[0].id ? undefined : first.target.id
    for (const { kind, ref } of claimed) {
      // Tried twice: a row left without an activity id looks like a lost send and would be posted again to everyone.
      try {
        await store.setActivityId(kind, ref, first.id, moveTo)
      } catch {
        try {
          await store.setActivityId(kind, ref, first.id, moveTo)
        } catch (e) {
          errors.push(`save activity id ${kind} ${ref}: ${message(e)}`)
        }
      }
    }
    return 'sent'
  } catch (e) {
    errors.push(`${what} (${o.label}): ${message(e)}`)
    for (const { kind, ref } of claimed) {
      try {
        await store.release(kind, ref)
      } catch (r) {
        errors.push(`release ${kind} ${ref}: ${message(r)}`)
      }
    }
    return 'failed'
  }
}

async function sendOne(
  p: PlannedCard,
  store: TeamsStore,
  connector: TeamsConnector,
  errors: string[],
  nowMs: number,
  countAttempt: () => void,
): Promise<CardOutcome['status']> {
  try {
    // A lost claim is released first, but only after a fresh read shows the same stale row (no other run
    // re-claimed it since). The claim then decides, as usual, which run sends it.
    for (const [ref, sentAt] of p.stale ?? []) {
      const row = await store.get(p.kind, ref)
      if (isStale(row, nowMs) && row.sent_at === sentAt) await store.release(p.kind, ref)
    }
    if (p.ticketRef?.sentAt) {
      const row = await store.get('ticket', p.ticketRef.ref)
      if (isStale(row, nowMs) && row.sent_at === p.ticketRef.sentAt) await store.release('ticket', p.ticketRef.ref)
    }
  } catch (e) {
    errors.push(`${p.kind} ${p.refs.join(',')} (${p.clientName}): ${message(e)}`)
    return 'failed'
  }
  const claims: CardClaim[] = p.refs.map((ref) => ({ kind: p.kind, ref }))
  if (p.ticketRef) claims.push({ kind: 'ticket', ref: p.ticketRef.ref })
  return sendToTargets(
    { claims, firstDecides: !!p.ticketRef, clientId: p.clientId, label: p.clientName, targets: p.targets, card: p.build },
    store,
    connector,
    errors,
    countAttempt,
  )
}
