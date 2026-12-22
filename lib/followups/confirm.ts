// Closing follow-ups on a client's confirmation ("Done", "Shared already", "Email sent", "already on Drive") and on a
// client file sent as a reply to our request. Pure and client-safe; job.ts does the reads, the model call and the writes.
// Spec: specs/followups-closing.md.
//
// 9 Dec 2026 check of 47 overdue follow-ups: about half were already done. The client's "Done" was dropped as an
// acknowledgement, and "Shared already" or "Email sent" were checked without the request they answer, so nothing closed.
//
// A confirming client message refers to the open items:
//   1. of its own conversation (conversation_id), when it has one and some open item shares it; else
//   2. asked in the latest team message before it (in the recent context) that is the source of an open item, among
//      items with no conversation or the same one (never items of another conversation).
// It closes without a model call only when that is exactly one open DOCUMENT request, the message is a bare
// confirmation with a delivery word ("Done", "Sent", "Shared already", "bhej diya"; isRuleConfirmation), the request
// is at most RULE_MAX_AGE_MS old, and the request is found in the context and is our LAST team message before the
// confirmation (in both cases above: a "Done" that answers a later, different team message in the same thread is not
// about the request). Everything else goes to the delivery model with the context (the request and what came after
// it); with no context at all, nothing is decided. Promises (our commitments) close only through the model.
// Receipt words ("Got it", "Received sir", "mil gaya") say the client saw or got our message, never that it sent
// something: they never refer to a document request, only to our promises, and only through the model.
import { isClientConfirmation, isDeliveryConfirmation, isRuleConfirmation } from './prefilter'
import type { FollowUpKind, ScanMessage } from './types'

/** resolved_by for items closed on a client's confirmation (rule or model). Free text column. */
export const CONFIRM_RESOLVED_BY = 'ai: client confirmed'
/** A deterministic close needs a request at most this old (by message time). Older ones go to the model. */
export const RULE_MAX_AGE_MS = 7 * 24 * 60 * 60_000
/** Messages given to the model: from the request to the confirmation, at most this many. */
export const CONFIRM_CONTEXT_MAX = 8
/** A client file counts as a reply to a request only within this many messages after it. */
export const FILE_REPLY_WINDOW = 6

/** An image file with no words: "[File shared: 3EB07E5A.jpg]" or a file name ("Screenshot (12).png"). */
const BARE_IMAGE_RE = /^(?:\[File shared:[^\]]*\.(?:jpe?g|png|webp)\]|[^\[\]\n]+\.(?:jpe?g|png|webp))$/i
const IMAGE_ITEM_RE = /\b(?:qr|screen ?shots?|photos?|images?|pictures?|scans?)\b/i

/** An open (or missed) item as the closing plan sees it. */
export type CloseEntry = {
  id: string
  kind: FollowUpKind
  conversationId: string | null
  sourceMessageId: string
  /** Message time of the source message (-Infinity when unknown). */
  sourceMs: number
}

/** Context message: only id, direction and time matter here. */
export type CloseContextMessage = Pick<ScanMessage, 'message_id' | 'direction' | 'message_timestamp'>

export type ConfirmPlan =
  | { path: 'none' }
  /** Close these ids without a model call. */
  | { path: 'rule'; ids: string[]; requestId: string | null }
  /** Ask the model which of these ids the confirmation delivers, with the context from requestId on. */
  | { path: 'ai'; ids: string[]; requestId: string | null }

/** The latest team message in the context that is the source of one of `entries`, and its index. */
function lastRequest(context: CloseContextMessage[], entries: CloseEntry[]): { index: number; id: string } | null {
  const sources = new Set(entries.map((e) => e.sourceMessageId))
  for (let i = context.length - 1; i >= 0; i--) {
    const m = context[i]
    if (m.direction === 'outgoing' && sources.has(m.message_id)) return { index: i, id: m.message_id }
  }
  return null
}

/** Index of the last team message in the context, or -1. */
function lastTeamIndex(context: CloseContextMessage[]): number {
  for (let i = context.length - 1; i >= 0; i--) if (context[i].direction === 'outgoing') return i
  return -1
}

/**
 * Which open items a client message confirms, and how to decide (rule or model). `context` is the recent chat before
 * the message, oldest first (store.contextBefore). Never resolves on a question or a negative (isClientConfirmation).
 */
export function planConfirmation(p: {
  body: string
  conversationId: string | null
  atMs: number
  entries: CloseEntry[]
  context: CloseContextMessage[]
}): ConfirmPlan {
  if (!isClientConfirmation(p.body)) return { path: 'none' }
  // "Got it" / "Received" after a document request: the client saw our ask, it did not send anything.
  const delivers = isDeliveryConfirmation(p.body)
  const eligible = p.entries.filter(
    (e) => e.kind !== 'repeat_ask' && e.sourceMs < p.atMs && (delivers || e.kind === 'promise'),
  )
  if (!eligible.length) return { path: 'none' }

  let targets: CloseEntry[] = []
  if (p.conversationId) targets = eligible.filter((e) => e.conversationId === p.conversationId)
  if (!targets.length) {
    // Items of another conversation are about something else.
    const near = eligible.filter((e) => !e.conversationId || !p.conversationId || e.conversationId === p.conversationId)
    const req = lastRequest(p.context, near)
    if (req) targets = near.filter((e) => e.sourceMessageId === req.id)
  }
  if (!targets.length) return { path: 'none' }

  const req = lastRequest(p.context, targets)
  const requestId = req?.id ?? null
  const only = targets.length === 1 ? targets[0] : null
  const fresh = !!only && p.atMs - only.sourceMs <= RULE_MAX_AGE_MS
  // The request must be in the context and be our last message before the confirmation, in both cases: "Done" to a
  // payment ask sent after the request is about the payment, not the request.
  const answersRequest = req !== null && req.id === only?.sourceMessageId && req.index === lastTeamIndex(p.context)
  if (only && only.kind === 'document' && fresh && answersRequest && isRuleConfirmation(p.body)) {
    return { path: 'rule', ids: [only.id], requestId }
  }
  // The model needs the chat to know what the confirmation answers: with none, nothing is decided.
  if (!p.context.length) return { path: 'none' }
  return { path: 'ai', ids: targets.map((e) => e.id), requestId }
}

/**
 * The context the model gets with a confirmation: from the request message to the end (the messages between it and
 * the confirmation), at most CONFIRM_CONTEXT_MAX; the last few messages when the request is not in the context.
 */
export function confirmationContext<T extends CloseContextMessage>(context: T[], requestId: string | null): T[] {
  const at = requestId ? context.findIndex((m) => m.message_id === requestId) : -1
  const from = at >= 0 ? at : Math.max(0, context.length - 4)
  return context.slice(from).slice(-CONFIRM_CONTEXT_MAX)
}

/**
 * Our own later message or file right after our promise ("will share the backup", then "010001.zip"): the chat from the
 * promise on, so the model can read a generic file name or a short "filed" with the promise it keeps (22 Dec 2026: kept
 * promises stayed "missed"). Undefined when no open promise was made within FILE_REPLY_WINDOW messages, and for an image
 * with no words unless a promise was to send an image: a bare photo is no proof of work, so it is read by its name alone.
 */
export function promiseContext<T extends CloseContextMessage>(
  context: T[],
  promises: (CloseEntry & { item: string })[],
  sent: string,
): T[] | undefined {
  const bareImage = BARE_IMAGE_RE.test(sent.trim())
  const recent = context.slice(-FILE_REPLY_WINDOW)
  const from = lastRequest(recent, promises.filter((e) => e.kind === 'promise' && (!bareImage || IMAGE_ITEM_RE.test(e.item))))
  return from ? recent.slice(from.index) : undefined
}

/**
 * A client file right after our request (within FILE_REPLY_WINDOW messages) is a reply to it: "can you share the
 * Tally backup?" then "1234 (2).zip" (9 Dec 2026 check). Returns the request id when one of the open document
 * requests came from such a message, so the model reads the file with the request; null otherwise.
 */
export function fileReplyRequest(context: CloseContextMessage[], docs: CloseEntry[]): string | null {
  const recent = context.slice(-FILE_REPLY_WINDOW)
  return lastRequest(recent, docs.filter((e) => e.kind === 'document'))?.id ?? null
}
