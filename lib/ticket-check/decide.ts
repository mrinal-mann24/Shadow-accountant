// Pure rules of the evening check: is a vote's proof real, and what do two votes add up to.
import { maskCredentials, maskTaxIds } from '@/lib/ai/redact'
import { hasNegativeWord, isAckOnly, isHoldingReply } from '@/lib/followups/prefilter'
import { refOf } from './prompt'
import type { ChatMessage, CheckContext, CheckDecision, CheckVote, Proof } from './types'

const QUOTE_MAX = 120
const REASON_MAX = 120

const FILE = /\[File shared: ([^\]]*)\]/gi
const PICTURE = /\.(jpe?g|png|gif|webp|heic|heif|bmp|mp4|mov|3gp|avi|webm|opus|ogg|oga|mp3|m4a|aac|amr|wav)$/i
/** WhatsApp's own id used as a file name ("3EB0F68B3B952915E9C8EA.pdf"): it says nothing about the file. */
const ID_NAME = /^[0-9A-F]{12,}(\.\w+)?$/i
const FINISH_WORD = /\b(done|completed?|sent|shared|uploaded|filed|paid|received|approved|corrected|fixed)\b|ho gaya|kar diya|bhej diya/i

/** Words, or a file whose name says what it is. A bare photo, voice note or unnamed file proves nothing. */
export function hasReadableProof(body: string): boolean {
  const words = body.replace(FILE, ' ').replace(/@\d{6,}/g, ' ')
  if (/[\p{L}\p{N}]/u.test(words)) return true
  return [...body.matchAll(FILE)].some((m) => {
    const name = m[1].trim()
    return !!name && !PICTURE.test(name) && !ID_NAME.test(name)
  })
}

/** Promises the shared word list misses, English and Hinglish. */
const PROMISE = /\b(kal|denge|dunga|doonga|deta h(?:u|oo)n?|karenge|karunga|karta h(?:u|oo)n?|working on|in progress|by (?:today|tonight|evening|eod|eow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|share by|trying to)\b/i
/** Longer messages are answers and reports that may well say "not" or "please"; those are left to the two models. */
const SHORT_WORDS = 15

/** A promise, a question, a "not done" or a bare acknowledgement. A false match only leaves the ticket at "not sure". */
function isNoProof(body: string): boolean {
  const words = body.replace(FILE, ' ').replace(/https?:\/\/\S+/gi, ' ').trim()
  if (!words) return false
  // A file that came with the words is a delivery, whatever the caption says ("Okay sir" + the invoice).
  if (hasReadableProof((body.match(FILE) ?? []).join(' '))) return false
  if (words.split(/\s+/).length <= SHORT_WORDS && (words.includes('?') || hasNegativeWord(words) || PROMISE.test(words))) return true
  return isHoldingReply(words) || (isAckOnly(words) && !FINISH_WORD.test(words))
}

function clip(s: string, max: number): string {
  const chars = Array.from(s)
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : s
}

/** Text safe to show outside the chat: no credentials, tax ids, phone mentions or links. One line. */
export function safeLine(text: string, max: number): string {
  const t = maskTaxIds(maskCredentials(text))
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/@\d{6,}/g, '')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    .replace(/(?<![A-Za-z0-9])\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z](?![A-Za-z0-9])/gi, '[GSTIN]')
    .replace(/(?<![A-Za-z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Za-z0-9])/gi, '[PAN]')
    .replace(/(?<!\d)(?:(?:\+?91|0)[ -]?)?[6-9](?:[ -]?\d){9}(?!\d)/g, '[phone]')
    .replace(/\s+/g, ' ')
    .trim()
  return clip(t, max)
}

/** The model's reason without message refs ("(m6)", "(m11, m46)"): they mean nothing outside the prompt. */
export function cleanReason(reason: string): string {
  return safeLine(reason.replace(/\s*\((?:see\s+)?m\d+(?:\s*(?:,|and|&|-|to|\/)\s*m\d+)*\)/gi, ''), REASON_MAX)
}

function findProof(vote: CheckVote, ctx: CheckContext): ChatMessage | null {
  const ref = vote.proof?.trim().toLowerCase()
  if (!ref) return null
  const m = ctx.messages.find((_, i) => refOf(i) === ref)
  // The message that opened the ticket raises the work, so it can never be the one that finishes it.
  // One attached to another ticket finished that one; it must not close two.
  if (m?.ticketId && m.ticketId !== ctx.ticket.id) return null
  if (!m || Date.parse(m.at) <= Date.parse(ctx.ticket.openedAt)) return null
  // Opened again after a close: the old proof is what the reopen disagreed with, so it must not close it again.
  if (ctx.ticket.closedBefore && Date.parse(m.at) <= Date.parse(ctx.ticket.closedBefore)) return null
  return hasReadableProof(m.body) && !isNoProof(m.body) ? m : null
}

/**
 * Combines two votes.
 * - done: both say done and each names a real message that proves it. The later message is kept as the proof.
 * - open: both say open.
 * - not_sure: everything else, including "done" with a missing, made-up, picture-only or promise proof.
 */
export function decide(a: CheckVote, b: CheckVote, ctx: CheckContext): CheckDecision {
  const pa = a.status === 'done' ? findProof(a, ctx) : null
  const pb = b.status === 'done' ? findProof(b, ctx) : null
  if (pa && pb) {
    const m = Date.parse(pb.at) > Date.parse(pa.at) ? pb : pa
    const proof: Proof = { messageId: m.id, at: m.at, direction: m.direction, quote: safeLine(m.body, QUOTE_MAX) }
    return { status: 'done', reason: cleanReason((m === pa ? a : b).reason), proof }
  }
  if (a.status === 'open' && b.status === 'open') return { status: 'open', reason: cleanReason(a.reason), proof: null }
  // The more careful vote explains what is missing.
  const careful = [a, b].find((v) => v.status === 'not_sure') ?? [a, b].find((v) => v.status === 'open')
  return {
    status: 'not_sure',
    reason: careful ? cleanReason(careful.reason) : 'Looks done, but no clear message in the chat proves it',
    proof: null,
  }
}
