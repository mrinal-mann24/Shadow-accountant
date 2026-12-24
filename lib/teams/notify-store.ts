import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { isActiveClient } from '@/lib/data/client-status'
import { closedByMap } from '@/lib/data/conversations'
import { billsForTickets } from '@/lib/payments/bill-reader'
import type { TicketBill } from '@/lib/payments/bill-tickets'
import { isWaitingOnUs } from '@/lib/data/waiting-side'
import type { ClosedBy } from '@/lib/data/types'
import { asksForCall } from '@/lib/council/call-request'
import { clientOnlyInforms, keepsTurnAfter } from '@/lib/council/reply-intent'
import { istDate } from '@/lib/followups/dates'
import { isHoldingReply } from '@/lib/followups/prefilter'
import { effectiveDirection, getTeamNumbers } from '@/lib/team'
import { isAutoTouchText } from '@/lib/touches/templates'
import type { TicketForCard } from './types'

// Read-only queries for the teams-notify job (service role). Every query is scoped to the pilot client ids
// the job passes in. The job talks to NotifyReads so it can be tested with an in-memory fake.

/** council_enabled and not Inactive. */
export type PilotClient = { clientId: string; clientName: string; vaId: string | null }

/**
 * warn is called with one line when a query returns exactly MAX_ROWS rows: rows are read oldest first, so the
 * newest may be missing. The job lists these lines in details.warnings (not errors, so the cron stays 200).
 */
export type ReadWarn = { warn?: (line: string) => void }

export interface NotifyReads {
  pilotClients(): Promise<PilotClient[]>
  /** status open, created_at >= createdSince AND opened_at >= openedSince. */
  newTickets(clients: PilotClient[], o: { createdSince: string; openedSince: string } & ReadWarn): Promise<TicketForCard[]>
  /**
   * The client is waiting on us (isWaitingOnUs: open, last_message_direction 'incoming', not an unpaid bill), with
   * last_message_at >= lastMessageSince.
   */
  waitingTickets(clients: PilotClient[], o: { lastMessageSince: string } & ReadWarn): Promise<TicketForCard[]>
  /**
   * The serious ones (SERIOUS_TAGS) the client is still waiting on, however old: they are repeated every day until
   * someone replies, so they have no lastMessageSince.
   */
  seriousTickets(clients: PilotClient[], o: ReadWarn): Promise<TicketForCard[]>
  /**
   * Ids of the tickets where nothing the client wrote on the ticket since our last message needs an answer: only files,
   * "Ok will check with staff" and the like (onlyInforms). When in doubt a ticket is left out, so its cards go out.
   */
  noReplyNeeded(tickets: WaitingRef[]): Promise<Set<string>>
  /**
   * Open tickets that moved since lastMessageSince with a call request nobody has answered: the client asked for a call
   * on the ticket (asksForCall) and no human on our team wrote in the group since. Unpaid bill tickets are included.
   */
  callRequests(clients: PilotClient[], o: { lastMessageSince: string } & ReadWarn): Promise<CallRequest[]>
  /** Ids of the tickets where anyone on our team wrote in the client's group after the client's last message, on any topic. */
  teamWroteSince(tickets: WaitingRef[]): Promise<Set<string>>
  /**
   * Ids of the tickets our team has already answered: a team message in the client's group after the ticket's last
   * client message that the council linked to this ticket, or that the council has not read yet (it runs every 15
   * minutes, reminders every 5). A team message the council put on another ticket or judged not a reply (no_action)
   * does not count: the council reads the conversation, so "hello sir" a day later is not taken as an answer.
   * Our automatic touches (first touch, holding reply) are not an answer either: reminders and escalations go on.
   */
  repliedTickets(tickets: WaitingRef[]): Promise<Set<string>>
  /**
   * Cards still live in Teams for tickets closed outside Teams (by the ticket council or in Shadow) since closedSince:
   * ticket / reminder / escalation rows with a saved activity id and no click recorded. Such a card still shows its
   * Close button; the job updates it to "closed".
   */
  closedTicketCards(clients: PilotClient[], o: { closedSince: string } & ReadWarn): Promise<ClosedTicketCard[]>
}

/**
 * at: the first unanswered request on the latest day the client asked. A request on a later day is a new one, because a
 * call we made by phone is not visible here.
 */
export type CallRequest = { ticket: TicketForCard; at: string }

export type WaitingRef = Pick<TicketForCard, 'id' | 'clientId' | 'lastMessageAt'>

/** One live card (its teams_notifications row) of a closed ticket. */
export type ClosedTicketCard = {
  kind: 'ticket' | 'reminder' | 'escalation'
  refId: string
  channelId: string
  activityId: string
  ticket: TicketForCard
  closedAt: string
  closedBy: ClosedBy
}

const TICKET_COLUMNS =
  'id, client_id, status, opened_at, opened_by, created_at, last_message_at, last_message_direction, va_id, sla_breached, title, summary, tag'
export const MAX_ROWS = 500
/**
 * Team messages read per waiting ticket when looking for a human reply. At most two automatic touches go out per
 * ask, so a real reply is always within this many rows.
 */
export const REPLY_SCAN_ROWS = 20

/** Messages read per ticket, newest first, to find what the client wrote since our last message. */
export const WAIT_SCAN_ROWS = 200
/** Group messages read per client, newest first, to find a call request nobody has answered. */
export const CALL_SCAN_ROWS = 100
/** Ticket tags (set by the ticket council) of a client who is unhappy or wants to leave. */
export const SERIOUS_TAGS = ['escalation', 'complaint'] as const

export function isSerious(t: Pick<TicketForCard, 'tag'>): boolean {
  return (SERIOUS_TAGS as readonly (string | null)[]).includes(t.tag)
}

type WaitMessage = { body: string | null; direction: string | null; sender_phone: string | null }

/**
 * True when nothing the client wrote since our last message needs an answer. `newestFirst` are the ticket's messages;
 * `complete` is false when older ones were not read. Our automatic touches are not a team message here, and a holding
 * reply ("Will check and revert") answers nothing, so what the client wrote before it still counts.
 */
export function onlyInforms(newestFirst: WaitMessage[], team: Set<string>, complete: boolean): boolean {
  const human = newestFirst.filter((m) => effectiveDirection(m, team) === 'incoming' || !isAutoTouchText(m.body))
  const isOurs = (m: WaitMessage) => effectiveDirection(m, team) === 'outgoing'
  const answered = human.findIndex((m) => isOurs(m) && !isHoldingReply(m.body))
  if (answered < 0 && !complete) return false
  const since = answered < 0 ? human : human.slice(0, answered)
  if (since.every(isOurs)) return false
  return since.every((m, i) => {
    if (isOurs(m)) return true
    const before = human.slice(i + 1).find(isOurs)
    return keepsTurnAfter(before?.body ?? null, m.body) || clientOnlyInforms(m.body)
  })
}

/** The warning line for a query that hit MAX_ROWS. */
export function rowLimitWarning(what: string): string {
  return `${what}: hit the ${MAX_ROWS}-row limit, newest may be missing`
}

function warnIfCapped(what: string, rows: unknown[] | null, o: ReadWarn): void {
  if ((rows?.length ?? 0) >= MAX_ROWS) o.warn?.(rowLimitWarning(what))
}

type ConversationRow = Pick<
  Database['public']['Tables']['conversations']['Row'],
  | 'id'
  | 'client_id'
  | 'status'
  | 'opened_at'
  | 'created_at'
  | 'last_message_at'
  | 'last_message_direction'
  | 'va_id'
  | 'sla_breached'
  | 'title'
  | 'summary'
  | 'tag'
>

function fail(where: string, error: { message: string } | null): void {
  if (error) throw new Error(`teams-notify ${where}: ${error.message}`)
}

export function supabaseNotifyReads(db: SupabaseClient<Database>, teamNumbers: () => Promise<Set<string>> = getTeamNumbers): NotifyReads {
  async function vaNames(ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    if (!ids.length) return out
    const { data, error } = await db.from('vas').select('va_id, va_name').in('va_id', ids)
    fail('vas', error)
    for (const v of data ?? []) out.set(v.va_id, v.va_name)
    return out
  }

  async function toCards(rows: ConversationRow[], clients: PilotClient[]): Promise<TicketForCard[]> {
    const byId = new Map(clients.map((c) => [c.clientId, c]))
    const scoped = rows.filter((r) => byId.has(r.client_id))
    const vaIdOf = (r: ConversationRow) => r.va_id ?? byId.get(r.client_id)?.vaId ?? null
    const names = await vaNames([...new Set(scoped.map(vaIdOf).filter((v): v is string => !!v))])
    return scoped.map((r) => {
      const vaId = vaIdOf(r)
      return {
        id: r.id,
        clientId: r.client_id,
        clientName: byId.get(r.client_id)!.clientName,
        title: r.title,
        summary: r.summary,
        tag: r.tag,
        status: r.status,
        openedAt: r.opened_at,
        lastMessageAt: r.last_message_at,
        lastMessageDirection: r.last_message_direction,
        vaId,
        vaName: vaId ? (names.get(vaId) ?? null) : null,
        // Stored history flag, not "breached now": see TicketForCard.slaBreached.
        slaBreached: r.sla_breached,
      }
    })
  }

  /** Of these open rows, the tickets the client is waiting on (isWaitingOnUs), as cards. */
  async function waitingCards(rows: (ConversationRow & { opened_by: string })[], clients: PilotClient[]): Promise<TicketForCard[]> {
    // The SQL already keeps open tickets where the client spoke last; the shared rule makes the final call, so an
    // unpaid payment bill (the client's turn even after their "ok") gets no "client waiting" nudge
    // (specs/payment-bill-tickets.md). A failed bill read keeps the old behaviour rather than drop reminders.
    let bills = new Map<string, TicketBill>()
    try {
      bills = await billsForTickets(
        db,
        rows.map((r) => ({ id: r.id, openedAt: r.opened_at, openedBy: r.opened_by })),
      )
    } catch (e) {
      console.error('[teams-notify] bill read failed, unpaid bills not filtered', e)
    }
    const waiting = rows.filter((r) =>
      isWaitingOnUs({
        status: r.status,
        openedBy: r.opened_by,
        lastMessageDirection: r.last_message_direction,
        bill: bills.get(r.id),
      }),
    )
    return toCards(waiting, clients)
  }

  return {
    async pilotClients() {
      const { data, error } = await db
        .from('clients')
        .select('client_id, client_name, va_id, status')
        .eq('council_enabled', true)
      fail('clients', error)
      return (data ?? [])
        .filter((c) => isActiveClient(c.status))
        .map((c) => ({ clientId: c.client_id, clientName: c.client_name, vaId: c.va_id }))
    },

    async newTickets(clients, o) {
      if (!clients.length) return []
      const { data, error } = await db
        .from('conversations')
        .select(TICKET_COLUMNS)
        .in(
          'client_id',
          clients.map((c) => c.clientId),
        )
        .eq('status', 'open')
        .gte('created_at', o.createdSince)
        .gte('opened_at', o.openedSince)
        .order('created_at', { ascending: true })
        .limit(MAX_ROWS)
      fail('new tickets', error)
      warnIfCapped('new tickets', data, o)
      return toCards(data ?? [], clients)
    },

    async waitingTickets(clients, o) {
      if (!clients.length) return []
      const { data, error } = await db
        .from('conversations')
        .select(TICKET_COLUMNS)
        .in(
          'client_id',
          clients.map((c) => c.clientId),
        )
        .eq('status', 'open')
        .eq('last_message_direction', 'incoming')
        .gte('last_message_at', o.lastMessageSince)
        .order('last_message_at', { ascending: true })
        .limit(MAX_ROWS)
      fail('waiting tickets', error)
      warnIfCapped('waiting tickets', data, o)
      return waitingCards(data ?? [], clients)
    },

    async seriousTickets(clients, o) {
      if (!clients.length) return []
      const { data, error } = await db
        .from('conversations')
        .select(TICKET_COLUMNS)
        .in(
          'client_id',
          clients.map((c) => c.clientId),
        )
        .eq('status', 'open')
        .eq('last_message_direction', 'incoming')
        .in('tag', [...SERIOUS_TAGS])
        .order('last_message_at', { ascending: true })
        .limit(MAX_ROWS)
      fail('serious tickets', error)
      warnIfCapped('serious tickets', data, o)
      return waitingCards(data ?? [], clients)
    },

    async noReplyNeeded(tickets) {
      if (!tickets.length) return new Set()
      const team = await teamNumbers()
      const ids = await Promise.all(
        tickets.map(async (t) => {
          const { data, error } = await db
            .from('client_messages')
            .select('body, direction, sender_phone')
            .eq('client_id', t.clientId)
            .eq('conversation_id', t.id)
            .order('message_timestamp', { ascending: false })
            .limit(WAIT_SCAN_ROWS)
          fail('waiting messages', error)
          const rows = data ?? []
          return onlyInforms(rows, team, rows.length < WAIT_SCAN_ROWS) ? t.id : null
        }),
      )
      return new Set(ids.filter((id): id is string => id !== null))
    },

    async callRequests(clients, o) {
      if (!clients.length) return []
      const open = await db
        .from('conversations')
        .select(TICKET_COLUMNS)
        .in(
          'client_id',
          clients.map((c) => c.clientId),
        )
        .eq('status', 'open')
        .eq('last_message_direction', 'incoming')
        .gte('last_message_at', o.lastMessageSince)
        .order('last_message_at', { ascending: true })
        .limit(MAX_ROWS)
      fail('call request tickets', open.error)
      warnIfCapped('call request tickets', open.data, o)
      const rows = open.data ?? []
      if (!rows.length) return []
      const team = await teamNumbers()
      const ids = new Set(rows.map((r) => r.id))
      const asked = new Map<string, string>()
      await Promise.all(
        [...new Set(rows.map((r) => r.client_id))].map(async (clientId) => {
          const { data, error } = await db
            .from('client_messages')
            .select('body, direction, sender_phone, message_timestamp, conversation_id')
            .eq('client_id', clientId)
            .order('message_timestamp', { ascending: false })
            .limit(CALL_SCAN_ROWS)
          fail('call requests', error)
          for (const m of data ?? []) {
            if (effectiveDirection(m, team) === 'outgoing') {
              if (isAutoTouchText(m.body)) continue
              break // someone on our team has written since: every older request is answered
            }
            if (!m.conversation_id || !ids.has(m.conversation_id) || !asksForCall(m.body)) continue
            const newer = asked.get(m.conversation_id)
            // Newest first: keep going back, but only within the latest day the client asked.
            if (!newer || istDate(newer) === istDate(m.message_timestamp)) asked.set(m.conversation_id, m.message_timestamp)
          }
        }),
      )
      const cards = await toCards(rows.filter((r) => asked.has(r.id)), clients)
      return cards.map((ticket) => ({ ticket, at: asked.get(ticket.id)! }))
    },

    async teamWroteSince(tickets) {
      if (!tickets.length) return new Set()
      const team = await teamNumbers()
      const ids = await Promise.all(
        tickets.map(async (t) => {
          const { data, error } = await db
            .from('client_messages')
            .select('body, direction, sender_phone')
            .eq('client_id', t.clientId)
            .gt('message_timestamp', t.lastMessageAt)
            .order('message_timestamp', { ascending: true })
            .limit(WAIT_SCAN_ROWS)
          fail('team messages', error)
          return (data ?? []).some((m) => effectiveDirection(m, team) === 'outgoing' && !isAutoTouchText(m.body)) ? t.id : null
        }),
      )
      return new Set(ids.filter((id): id is string => id !== null))
    },

    async repliedTickets(tickets) {
      // One exact existence check per waiting ticket (only overdue ones reach here, so a handful): no shared row cap
      // can hide a recent reply.
      const replied = await Promise.all(
        tickets.map(async (t) => {
          const { data, error } = await db
            .from('client_messages')
            .select('message_id, body')
            .eq('client_id', t.clientId)
            .eq('direction', 'outgoing')
            .gt('message_timestamp', t.lastMessageAt)
            .or(`processed_at.is.null,conversation_id.eq.${t.id}`)
            .order('message_timestamp', { ascending: true })
            .limit(REPLY_SCAN_ROWS)
          fail('team replies', error)
          return (data ?? []).some((m) => !isAutoTouchText(m.body)) ? t.id : null
        }),
      )
      return new Set(replied.filter((id): id is string => id !== null))
    },

    async closedTicketCards(clients, o) {
      if (!clients.length) return []
      const clientIds = clients.map((c) => c.clientId)
      const closed = await db
        .from('conversations')
        .select(`${TICKET_COLUMNS}, closed_at`)
        .in('client_id', clientIds)
        .eq('status', 'closed')
        .gte('closed_at', o.closedSince)
        .order('closed_at', { ascending: true })
        .limit(MAX_ROWS)
      fail('closed tickets', closed.error)
      warnIfCapped('closed tickets', closed.data, o)
      const tickets = (closed.data ?? []).filter((t): t is typeof t & { closed_at: string } => !!t.closed_at)
      if (!tickets.length) return []

      const live = await db
        .from('teams_notifications')
        .select('kind, ref_id, channel_id, activity_id')
        .in('client_id', clientIds)
        .in('kind', ['ticket', 'reminder', 'escalation'])
        .is('action', null)
        .not('activity_id', 'is', null)
        .order('sent_at', { ascending: false })
        .limit(MAX_ROWS)
      fail('live cards', live.error)
      warnIfCapped('live cards', live.data, o)
      const byTicket = new Map(tickets.map((t) => [t.id, t]))
      const rows = (live.data ?? []).filter((r) => r.activity_id && byTicket.has(r.ref_id.split('@')[0]))
      if (!rows.length) return []

      const used = [...new Set(rows.map((r) => r.ref_id.split('@')[0]))].map((id) => byTicket.get(id)!)
      const [cards, by] = await Promise.all([
        toCards(used, clients),
        closedByMap(
          db,
          used.map((t) => ({ id: t.id, closedAt: t.closed_at, summary: t.summary })),
        ),
      ])
      const cardById = new Map(cards.map((c) => [c.id, c]))
      return rows.flatMap((r) => {
        const id = r.ref_id.split('@')[0]
        const ticket = cardById.get(id)
        const t = byTicket.get(id)!
        if (!ticket) return []
        return [
          {
            kind: r.kind as ClosedTicketCard['kind'],
            refId: r.ref_id,
            channelId: r.channel_id,
            activityId: r.activity_id!,
            ticket,
            closedAt: t.closed_at,
            closedBy: by.get(id) ?? 'person',
          },
        ]
      })
    },

  }
}
