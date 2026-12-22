// Whose turn an open ticket is, and whether its SLA is breached right now. The one rule every screen, job and agent
// uses: change it here, never inline. Pure and client-safe (types only).
import { isUnpaidBill } from '@/lib/payments/bill-tickets'
import type { ConversationItem } from './types'

export type WaitingSide = 'us' | 'client'

/** The ticket fields the turn rules read. DB readers map their rows to this shape. */
export type TurnFields = Pick<ConversationItem, 'status' | 'openedBy' | 'lastMessageDirection' | 'bill'>

/**
 * Which side holds the work on a ticket. 'client' when our team raised the ticket (asked the client for something) and
 * our message is still the last one: the client has not answered, so it does not count against the team. Also 'client'
 * for an unpaid payment bill, whoever spoke last: an "ok, noted" from the client does not pay it
 * (specs/payment-bill-tickets.md). Everything else is 'us', including a ticket where our team replied last but the
 * work is still open. Known limit: a ticket the client raised where we then asked them a question stays 'us'
 * (the stored data cannot tell a question from an answer).
 */
export function waitingSide(t: Pick<TurnFields, 'openedBy' | 'lastMessageDirection' | 'bill'>): WaitingSide {
  if (isUnpaidBill(t)) return 'client'
  return t.openedBy === 'outgoing' && t.lastMessageDirection === 'outgoing' ? 'client' : 'us'
}

/**
 * The client is waiting for a reply from us: an open ticket on our side whose last message is from the client
 * (stored last_message_direction 'incoming'). This drives the waiting clock, the red rows, the Home queue, the
 * Suggested reply box and the Teams "client waiting" reminders. Not waiting on us: a closed ticket, a ticket where our
 * team spoke last, or an unpaid bill (the client's turn even after their "ok").
 */
export function isWaitingOnUs(t: TurnFields): boolean {
  return t.status === 'open' && t.lastMessageDirection === 'incoming' && waitingSide(t) === 'us'
}

/**
 * Clients waiting for a reply: the distinct clients with at least one ticket waiting on us (isWaitingOnUs). Two waiting
 * tickets of one client count once. Live (read from the tickets), unlike client_scores.unanswered_count, the daily
 * snapshot. Every "Unanswered" / "clients waiting for a reply" count uses this over the same tickets as the screen's
 * "waiting on us" count (Home: its 7-day window; Team and Admin: every open ticket). Use `.size` for the count.
 */
export function clientsWaitingOnUs(tickets: readonly (TurnFields & { clientId: string })[]): Set<string> {
  const ids = new Set<string>()
  for (const t of tickets) if (isWaitingOnUs(t)) ids.add(t.clientId)
  return ids
}

/**
 * SLA breached now: the stored flag is set and the client is still waiting on us. conversations.sla_breached is a
 * record of the latest wait: the ticket council sets it once the client has waited past the SLA. Our reply on the ticket
 * leaves it set; it is cleared when the client's next message starts a new wait, when the team has answered the last
 * client message in time elsewhere in the chat, and on an unpaid bill ticket.
 * Screens, counts and the agent show this "now" version; read the stored flag only for history (for example "SLA was
 * breached earlier" on a ticket our team has since answered).
 */
export function isSlaBreachedNow(t: TurnFields & Pick<ConversationItem, 'slaBreached'>): boolean {
  return t.slaBreached && isWaitingOnUs(t)
}
