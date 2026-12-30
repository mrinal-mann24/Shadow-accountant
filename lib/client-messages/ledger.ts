// The record of client messages: settings row 'client_messages' (specs/client-messages.md). Pure: every change takes a
// ledger and returns the next one, or null when it is not allowed from the message's current state. The store saves with
// compare-and-swap, so the first change wins (approve and cancel, or two job runs).
//
// draft -> approved -> sending -> sent | unconfirmed | not_sent
// draft -> cancelled | expired      approved -> cancelled | not_sent
import { z } from 'zod'

export const CLIENT_MESSAGES_KEY = 'client_messages'
export const CLIENT_MESSAGES_ENABLED_KEY = 'client_messages_enabled'

/** A card nobody approved closes after this, or at the chosen time if that is earlier. */
export const DRAFT_MS = 24 * 60 * 60_000
/** A message that could not go within this time after it was due is not sent any more. */
export const LATE_MS = 30 * 60_000
/** How long to wait for the message to show up in the client's group. */
export const CONFIRM_MS = 10 * 60_000
/** Ended messages are kept this long. */
export const KEEP_MS = 30 * 24 * 60 * 60_000
/** Tries to tell the person in Teams. The wait doubles from 2 minutes, so 10 tries cover about 17 hours. */
export const MAX_TELLS = 10
export const TELL_AGAIN_MS = 2 * 60_000

const iso = z.string().refine((v) => !Number.isNaN(Date.parse(v)))
const personSchema = z.object({ email: z.string().min(1), name: z.string() })
const chatSchema = z.object({ serviceUrl: z.string().min(1), conversationId: z.string().min(1), activityId: z.string().nullable() })

export const NOT_SENT_REASONS = ['late', 'switched_off', 'client_inactive', 'group_changed', 'refused'] as const

const messageSchema = z.object({
  clientId: z.string().min(1),
  clientName: z.string(),
  /** clients.whatsapp_group_id when it was written. A different group at sending time stops it. */
  groupId: z.string().min(1),
  groupName: z.string().nullable(),
  text: z.string().min(1),
  /** The person's own words. False: Shadow worded it, and the card says so. */
  ownWords: z.boolean(),
  /** null: as soon as it is approved. */
  sendAt: iso.nullable(),
  requestedBy: personSchema,
  createdAt: iso,
  status: z.enum(['draft', 'approved', 'sending', 'sent', 'unconfirmed', 'not_sent', 'cancelled', 'expired']),
  approvedBy: personSchema.optional(),
  approvedAt: iso.optional(),
  /** When a job run took it to send it. From here it is never sent again. */
  claimedAt: iso.optional(),
  endedAt: iso.optional(),
  reason: z.enum(NOT_SENT_REASONS).optional(),
  /** The 1:1 chat with the card, for updating it and for the note. */
  chat: chatSchema.optional(),
  /** The person was told how it ended (or there was nothing to tell). */
  told: z.boolean().optional(),
  tells: z.number().int().optional(),
  toldTryAt: iso.optional(),
})

const ledgerSchema = z.object({ version: z.literal(1), messages: z.record(z.string(), messageSchema) })

export type ClientMessage = z.infer<typeof messageSchema>
export type ClientMessageView = ClientMessage & { id: string }
export type ClientMessageLedger = z.infer<typeof ledgerSchema>
export type NotSentReason = (typeof NOT_SENT_REASONS)[number]
export type Person = z.infer<typeof personSchema>
export type ChatRef = z.infer<typeof chatSchema>

export const emptyLedger = (): ClientMessageLedger => ({ version: 1, messages: {} })

/** The stored value, or null when any part of it cannot be read: then nothing may be sent or saved over it. */
export function parseLedger(value: string | null | undefined): ClientMessageLedger | null {
  if (!value?.trim()) return emptyLedger()
  try {
    const r = ledgerSchema.safeParse(JSON.parse(value))
    return r.success ? r.data : null
  } catch {
    return null
  }
}

export type Enabled = { all: true } | { clientIds: string[] }

/** settings 'client_messages_enabled'. Missing or unreadable: off for everyone. */
export function parseEnabled(value: string | null | undefined): Enabled {
  const off = { clientIds: [] }
  try {
    const v = JSON.parse(value ?? '') as { all?: unknown; clientIds?: unknown } | null
    if (v?.all === true) return { all: true }
    return Array.isArray(v?.clientIds) ? { clientIds: v.clientIds.filter((x): x is string => typeof x === 'string') } : off
  } catch {
    return off
  }
}

export function isEnabled(enabled: Enabled, clientId: string): boolean {
  return 'all' in enabled || enabled.clientIds.includes(clientId)
}

export function getMessage(ledger: ClientMessageLedger, id: string): ClientMessageView | null {
  return Object.hasOwn(ledger.messages, id) ? { ...ledger.messages[id], id } : null
}

const ms = (at: string) => Date.parse(at)

/** When an unapproved card closes. */
export function draftDeadline(m: ClientMessage): number {
  const day = ms(m.createdAt) + DRAFT_MS
  return m.sendAt ? Math.min(day, ms(m.sendAt)) : day
}

/** When an approved message is due. */
export function dueAt(m: ClientMessage): number {
  return ms(m.sendAt ?? m.approvedAt ?? m.createdAt)
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** True when this is the person who asked for the message. Only they get its card, so only they may answer it. */
export function isRequester(m: ClientMessage, email: string): boolean {
  return same(m.requestedBy.email, email)
}

/** Messages with the same client and text already shown as sent, taken at or after `since`: each needs its own one in the group. */
export function sentTwins(l: ClientMessageLedger, m: ClientMessageView, since: number): number {
  return Object.entries(l.messages).filter(
    ([id, x]) => id !== m.id && x.status === 'sent' && x.clientId === m.clientId && x.text === m.text && !!x.claimedAt && ms(x.claimedAt) >= since,
  ).length
}

function set(ledger: ClientMessageLedger, id: string, patch: Partial<ClientMessage>): ClientMessageLedger {
  return { ...ledger, messages: { ...ledger.messages, [id]: { ...ledger.messages[id], ...patch } } }
}

export type Change = (ledger: ClientMessageLedger) => ClientMessageLedger | null

export function addDraft(id: string, m: Omit<ClientMessage, 'status'>): Change {
  return (l) => (Object.hasOwn(l.messages, id) ? null : { ...l, messages: { ...l.messages, [id]: { ...m, status: 'draft' } } })
}

/** Remembers where the card is. An answer that came first may already have saved it. */
export function attachChat(id: string, chat: ChatRef): Change {
  return (l) => (getMessage(l, id) && !l.messages[id].chat ? set(l, id, { chat }) : null)
}

export function approve(id: string, by: Person, chat: ChatRef, now: Date): Change {
  return (l) => {
    const m = getMessage(l, id)
    if (m?.status !== 'draft' || now.getTime() >= draftDeadline(m)) return null
    return set(l, id, { status: 'approved', approvedBy: by, approvedAt: now.toISOString(), chat: m.chat ?? chat })
  }
}

export function cancel(id: string, now: Date): Change {
  return (l) => {
    const m = getMessage(l, id)
    if (m?.status !== 'draft' && m?.status !== 'approved') return null
    return set(l, id, { status: 'cancelled', endedAt: now.toISOString(), told: true }) // the click updates the card
  }
}

/** Takes an approved message for sending. Null for anything else, so one approval is sent at most once. */
export function claim(id: string, now: Date): Change {
  return (l) => (getMessage(l, id)?.status === 'approved' ? set(l, id, { status: 'sending', claimedAt: now.toISOString() }) : null)
}

export function markNotSent(id: string, reason: NotSentReason, now: Date): Change {
  return (l) => {
    const s = getMessage(l, id)?.status
    // After the claim only a clear refusal from WhatsApp means it did not go.
    if (s !== 'approved' && !(s === 'sending' && reason === 'refused')) return null
    return set(l, id, { status: 'not_sent', reason, endedAt: now.toISOString() })
  }
}

export function markEnded(id: string, status: 'sent' | 'unconfirmed', now: Date): Change {
  return (l) => (getMessage(l, id)?.status === 'sending' ? set(l, id, { status, endedAt: now.toISOString() }) : null)
}

/** Closes unapproved cards whose time is over and drops old ended messages. Null when there is nothing to do. */
export function tidy(now: Date): Change {
  return (l) => {
    let changed = false
    const messages: Record<string, ClientMessage> = {}
    for (const [id, m] of Object.entries(l.messages)) {
      if (m.endedAt && now.getTime() - ms(m.endedAt) > KEEP_MS) changed = true
      else if (m.status === 'draft' && now.getTime() >= draftDeadline(m)) {
        changed = true
        messages[id] = { ...m, status: 'expired', endedAt: now.toISOString() }
      } else messages[id] = m
    }
    return changed ? { ...l, messages } : null
  }
}

/** Ended messages whose person was not told yet, and no other run is telling them now. */
export function toTell(l: ClientMessageLedger, now: Date): ClientMessageView[] {
  return Object.entries(l.messages)
    .filter(([, m]) => {
      const tells = m.tells ?? 0
      if (!m.endedAt || m.told || tells >= MAX_TELLS) return false
      return !m.toldTryAt || now.getTime() - ms(m.toldTryAt) >= TELL_AGAIN_MS * 2 ** (tells - 1)
    })
    .map(([id, m]) => ({ ...m, id }))
}

/** Taken before telling, so two runs do not tell twice. */
export function claimTell(id: string, now: Date): Change {
  return (l) => {
    const m = toTell(l, now).find((x) => x.id === id)
    if (!m) return null
    return set(l, id, { tells: (m.tells ?? 0) + 1, toldTryAt: now.toISOString() })
  }
}

export function markTold(id: string): Change {
  return (l) => (getMessage(l, id) && !l.messages[id].told ? set(l, id, { told: true }) : null)
}
