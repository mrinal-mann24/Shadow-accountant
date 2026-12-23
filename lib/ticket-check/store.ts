import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/db/types'
import { supabaseCouncilStore } from '@/lib/council/store'
import { isActiveClient } from '@/lib/data/client-status'
import { verdictTimes } from '@/lib/data/conversations'
import { effectiveDirection } from '@/lib/team'
import { isTestClient } from '@/lib/test-clients'
import { isAutoTouchText } from '@/lib/touches/templates'
import { lastEveningClose } from './note'
import type { ChatMessage, OpenTicket } from './types'

// Every database read and write of the evening ticket check. Reads are scoped to one client at a time.

/** Newest messages of the ticket itself, and of the client's whole chat, shown to the models. */
export const OWN_MESSAGES = 60
export const CHAT_MESSAGES = 120
/** The ticket's first messages are always kept: they say what was asked. */
export const FIRST_MESSAGES = 5
const MAX_TICKETS = 1000

/** readUpTo: time of the newest message read (automatic ones too), or null when there are none. */
export type Chat = { messages: ChatMessage[]; trimmed: boolean; readUpTo: string | null }

export interface TicketCheckStore {
  /**
   * Open tickets of active clients with the council on (only the council can reopen a wrong close), oldest first. Test
   * clients only when asked for by id.
   */
  openTickets(clientIds?: string[]): Promise<OpenTicket[]>
  /** Ids of open tickets that are a monthly bill: they close when the payment is recorded, not from the chat. */
  billTicketIds(clientIds: string[]): Promise<Set<string>>
  /** Messages since the ticket opened, oldest first. `until` (ISO) leaves later ones out (used by the test set). */
  chat(ticket: OpenTicket, team: Set<string>, until?: string): Promise<Chat>
  /**
   * Closes the ticket only if it is still open, unchanged, and the client's chat has nothing newer than readUpTo.
   * False when it was not closed.
   */
  close(ticket: OpenTicket, patch: { closedAt: string; summary: string; readUpTo: string }): Promise<boolean>
}

/** The latest of some times, or null. */
function latest(times: (string | null)[]): string | null {
  // Keeps the stored text (microseconds), so "newer than" never matches the message itself.
  return times.reduce<string | null>((a, t) => (t && (!a || Date.parse(t) > Date.parse(a) || (Date.parse(t) === Date.parse(a) && t > a)) ? t : a), null)
}

const COLUMNS = 'message_id, body, direction, sender_phone, sender_name, message_timestamp, conversation_id'

function fail(where: string, error: { message: string } | null): void {
  if (error) throw new Error(`ticket-check ${where}: ${error.message}`)
}

export function supabaseTicketCheckStore(db: SupabaseClient<Database>): TicketCheckStore {
  return {
    async openTickets(clientIds) {
      let q = db
        .from('conversations')
        .select('id, client_id, title, summary, opened_at, opened_by, last_message_at, updated_at, clients!inner(client_name, status, council_enabled)')
        .eq('status', 'open')
      if (clientIds?.length) q = q.in('client_id', clientIds)
      const { data, error } = await q.order('opened_at').order('id').limit(MAX_TICKETS)
      fail('open tickets', error)
      const rows = data ?? []
      if (rows.length >= MAX_TICKETS) throw new Error(`ticket-check: ${MAX_TICKETS} or more open tickets, split the run by client`)
      const live = rows.filter(
        (r) => isActiveClient(r.clients.status) && r.clients.council_enabled && (!!clientIds?.length || !isTestClient(r.client_id)))
      // An open ticket with a council close or reopen on it was opened again. Throws on a read error: then nothing is
      // closed. The evening check's own note is erased when the council reopens, so the reopen itself counts too.
      const councilTimes = await verdictTimes(
        db,
        live.map((r) => r.id),
        ['close', 'reopen'],
      )
      return live.map((r) => ({
          id: r.id,
          clientId: r.client_id,
          clientName: r.clients.client_name,
          title: r.title,
          summary: r.summary,
          openedAt: r.opened_at,
          openedBy: r.opened_by,
          lastMessageAt: r.last_message_at,
          updatedAt: r.updated_at,
          closedBefore: latest([...(councilTimes.get(r.id) ?? []), lastEveningClose(r.summary)]),
        }))
    },

    async billTicketIds(clientIds) {
      const bills = await supabaseCouncilStore(db).openBillTickets!(clientIds)
      return new Set(bills.map((b) => b.id))
    },

    async chat(ticket, team, until) {
      const base = () => {
        const q = db
          .from('client_messages')
          .select(COLUMNS)
          .eq('client_id', ticket.clientId)
          .gte('message_timestamp', ticket.openedAt)
        return until ? q.lte('message_timestamp', until) : q
      }
      const [first, own, recent] = await Promise.all([
        base().eq('conversation_id', ticket.id).order('message_timestamp').order('message_id').limit(FIRST_MESSAGES),
        base()
          .eq('conversation_id', ticket.id)
          .order('message_timestamp', { ascending: false })
          .order('message_id', { ascending: false })
          .limit(OWN_MESSAGES),
        base()
          .order('message_timestamp', { ascending: false })
          .order('message_id', { ascending: false })
          .limit(CHAT_MESSAGES),
      ])
      fail('first messages', first.error)
      fail('ticket messages', own.error)
      fail('chat messages', recent.error)
      const byId = new Map([...(first.data ?? []), ...(own.data ?? []), ...(recent.data ?? [])].map((m) => [m.message_id, m]))
      const messages = [...byId.values()]
        // Our automatic reminders are not a person's reply and never prove anything.
        .filter((m) => !isAutoTouchText(m.body))
        .sort((x, y) => Date.parse(x.message_timestamp) - Date.parse(y.message_timestamp) || x.message_id.localeCompare(y.message_id))
        .map((m) => ({
          id: m.message_id,
          at: m.message_timestamp,
          sender: m.sender_name,
          direction: effectiveDirection(m, team),
          body: m.body,
          ticketId: m.conversation_id,
        }))
      const readUpTo = latest([...byId.values()].map((m) => m.message_timestamp))
      return { messages, readUpTo, trimmed: (own.data?.length ?? 0) >= OWN_MESSAGES || (recent.data?.length ?? 0) >= CHAT_MESSAGES }
    },

    async close(ticket, patch) {
      // A ticket's last_message_at moves only when the council reads a message, up to 15 minutes later: look at the chat.
      const newer = await db
        .from('client_messages')
        .select('message_id')
        .eq('client_id', ticket.clientId)
        .gt('message_timestamp', patch.readUpTo)
        .limit(1)
      fail('newer messages', newer.error)
      if (newer.data?.length) return false
      const { data, error } = await db
        .from('conversations')
        .update({ status: 'closed', closed_at: patch.closedAt, summary: patch.summary, updated_at: patch.closedAt })
        .eq('id', ticket.id)
        .eq('status', 'open')
        .eq('last_message_at', ticket.lastMessageAt)
        .eq('updated_at', ticket.updatedAt)
        .select('id')
      fail('close', error)
      return (data ?? []).length > 0
    },
  }
}
