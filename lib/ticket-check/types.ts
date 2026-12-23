// Evening ticket check: re-reads every open ticket's chat and decides done, not sure or open.
// Spec: specs/evening-ticket-check.md
import { z } from 'zod'

export const CHECK_STATUSES = ['done', 'not_sure', 'open'] as const
export type CheckStatus = (typeof CHECK_STATUSES)[number]

/** What each model must return. Structured output only; no tools. */
export const checkVoteSchema = z.object({
  status: z.enum(CHECK_STATUSES).describe('done: all the work is finished. open: work is clearly pending. not_sure: the chat does not settle it.'),
  proof: z.string().nullable().describe('For done: the ref (for example "m12") of the one message that best proves it. Otherwise null.'),
  reason: z.string().describe('One short plain line, at most 90 characters, no refs: what finished it, what is pending, or what is unclear.'),
})
export type CheckVote = z.infer<typeof checkVoteSchema>

export type OpenTicket = {
  id: string
  clientId: string
  clientName: string
  title: string | null
  summary: string
  openedAt: string
  openedBy: string
  lastMessageAt: string
  updatedAt: string
  /** Set when it was closed or opened again before: only messages after this can prove a new finish. */
  closedBefore: string | null
}

export type ChatMessage = {
  id: string
  at: string
  sender: string | null
  direction: 'incoming' | 'outgoing'
  body: string
  /** The ticket the council attached it to, or null. */
  ticketId: string | null
}

export type CheckContext = {
  ticket: OpenTicket
  /** Oldest first. The ticket's own messages and the rest of the client's chat since the ticket opened. */
  messages: ChatMessage[]
  /** True when older messages were left out to keep the prompt short. */
  trimmed: boolean
  /** The client's other open tickets, so a "done" about one of them is not read as proof for this one. */
  otherTickets: string[]
  now: string
}

export type Proof = { messageId: string; at: string; direction: 'incoming' | 'outgoing'; quote: string }

export type CheckDecision = { status: CheckStatus; reason: string; proof: Proof | null }

/** One line of the job's answer, read by the n8n evening message. */
export type CheckedTicket = {
  id: string
  client: string
  title: string
  status: CheckStatus
  reason: string
  proof: string | null
  /** True only when this run really closed it. */
  closed: boolean
}
