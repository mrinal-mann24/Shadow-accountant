// Approval of client reminders: no reminder goes out until a person on the client's team approved that exact text.
// Pure helpers on the nudges ledger (settings 'nudges_sent', key `approvals`). Never mutates. The ledger's
// compare-and-swap makes the first click win. Spec: specs/followup-approval.md.
//
//   waiting -> approved -> sending -> sent | not_sent
//   waiting or approved -> not_sent (everything received, the client replied, ...)
//   approved -> waiting when a document is removed: the new text needs its own approval.
//
// A waiting or approved one past expiresAt is over (approvalOver), whatever its status says.
import { claimNudge, nudgesWithoutShadow, recordNudge, type NudgeOutcome } from './nudge-ledger'
import { istDay, type NudgeLedger } from './nudge-plan'
import { nudgeText } from './nudge-text'
import { isOfficeHours, OFFICE_CLOSE_MIN } from './templates'
import type { TouchMode } from './types'

export type ApprovalStatus = 'waiting' | 'approved' | 'sending' | 'sent' | 'not_sent'
/** Why an approval ended without a message. */
export type NotSentReason = 'all_received' | 'client_replied' | 'team_chased' | 'follow_up_closed' | 'already_messaged' | 'no_longer_due' | 'expired' | 'send_failed' | 'unconfirmed'
export type ApprovalPerson = { email: string; name: string }
/** `holdUntil`: the agreed date (NudgeItem.holdUntil) when it was asked about, if there was one. */
export type ApprovalItem = { followUpId: string; n: number; phrase: string; holdUntil?: string }
/** One posted copy of the Teams card, so every copy can be updated. */
export type ApprovalCard = { serviceUrl: string; conversationId: string; activityId: string }

export type NudgeApproval = {
  clientId: string
  mode: TouchMode
  /** The documents still in the message. */
  items: ApprovalItem[]
  /** The exact WhatsApp message. */
  text: string
  /** Goes up each time the text changes. A click on a card with an older rev approves nothing. */
  rev: number
  /** PlannedNudge.since: the checks just before sending read messages from here. */
  since: string
  askedAt: string
  /** Office close of the day it was asked. */
  expiresAt: string
  status: ApprovalStatus
  approvedBy?: ApprovalPerson
  approvedAt?: string
  reason?: NotSentReason
  received: { followUpId: string; by: ApprovalPerson; at: string }[]
  cards: ApprovalCard[]
}

/** Why a click changed nothing. */
export type ApprovalRefusal = 'not_found' | 'expired' | 'already_answered' | 'text_changed'
/** ApprovalRefusal in words. The card or page itself shows who answered and what happened. */
export const APPROVAL_REFUSED: Record<ApprovalRefusal, string> = {
  already_answered: 'This reminder was already answered or closed.',
  expired: 'This question has closed for the day.',
  text_changed: 'The message has changed. Please read it again before you approve.',
  not_found: 'This document is not in the reminder any more.',
}
export type ApprovalResult = { ok: true; ledger: NudgeLedger; approval: NudgeApproval } | { ok: false; refusal: ApprovalRefusal }

export const APPROVAL_NOT_FOUND = 'This reminder was not found.'
/** The ledger is damaged or kept changing: nothing was saved. Safe to show as it is. */
export const APPROVAL_NOT_SAVED = 'Could not save your answer. Please try again in a minute.'

/** "Already received" was recorded, but the follow-up itself could not be closed. */
export const RECEIVED_NOT_DONE = 'The document could not be marked done. Please press Done on it in the follow-up list in Shadow.'
/** An answer to a trial question after reminders went live. */
export const TRIAL_OVER = 'This was a trial question. Shadow will ask again before it sends anything to the client.'

const IST_OFFSET_MS = 330 * 60_000
const DAY_MS = 24 * 60 * 60_000

/** 18:30 IST on the day of `now`. */
export function approvalExpiry(now: Date): string {
  const istMidnight = Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS
  return new Date(istMidnight + OFFICE_CLOSE_MIN * 60_000).toISOString()
}

/** True when nothing more can happen to it: sent, not sent, or its day ended before it was sent. */
export function approvalOver(a: NudgeApproval, now: Date): boolean {
  if (a.status === 'sent' || a.status === 'not_sent') return true
  return a.status !== 'sending' && now.getTime() >= Date.parse(a.expiresAt)
}

/** The client's latest approval in this mode, or null. A trial (shadow) approval never counts for live. */
export function latestApproval(ledger: NudgeLedger, clientId: string, mode: TouchMode): { id: string; approval: NudgeApproval } | null {
  let best: { id: string; approval: NudgeApproval } | null = null
  for (const [id, approval] of Object.entries(ledger.approvals ?? {})) {
    if (approval.clientId !== clientId || approval.mode !== mode) continue
    if (!best || Date.parse(approval.askedAt) > Date.parse(best.approval.askedAt)) best = { id, approval }
  }
  return best
}

/**
 * Follow-up id to the last time the team got a Teams card asking about its reminder, in this mode. Without a posted card
 * nobody was told, so it is left out (the follow-ups job then sends its own chase card).
 */
export function lastCardAsk(ledger: NudgeLedger, mode: TouchMode): Map<string, string> {
  const last = new Map<string, string>()
  for (const a of Object.values(ledger.approvals ?? {})) {
    if (a.mode !== mode || a.cards.length === 0) continue
    for (const { followUpId } of a.items) {
      const before = last.get(followUpId)
      if (!before || Date.parse(a.askedAt) > Date.parse(before)) last.set(followUpId, a.askedAt)
    }
  }
  return last
}

function put(ledger: NudgeLedger, id: string, approval: NudgeApproval): NudgeLedger {
  return { ...ledger, approvals: { ...ledger.approvals, [id]: approval } }
}

/** Only the email and name are stored (an AppUser carries more). The parser rejects a person without an email. */
function person(by: ApprovalPerson): ApprovalPerson {
  if (!by.email) throw new Error('approval: the person has no email')
  return { email: by.email, name: by.name }
}

function textOf(items: ApprovalItem[]): string {
  return nudgeText(
    items.map((x) => x.phrase),
    Math.max(...items.map((x) => x.n)),
  )
}

/** Adds a waiting approval. Throws outside office hours, or when the client was already asked about today. */
export function askApproval(
  ledger: NudgeLedger,
  id: string,
  o: { clientId: string; mode: TouchMode; items: ApprovalItem[]; since: string },
  now: Date,
): NudgeLedger {
  if (o.items.length === 0) throw new Error('askApproval: no items')
  if (o.items.some((x) => !x.followUpId || !x.phrase)) throw new Error('askApproval: an item has no id or wording')
  if (!isOfficeHours(now)) throw new Error('askApproval: outside office hours')
  if (ledger.approvals?.[id]) throw new Error('askApproval: this id is already used')
  const last = latestApproval(ledger, o.clientId, o.mode)
  if (last && istDay(Date.parse(last.approval.askedAt)) === istDay(now.getTime())) {
    throw new Error('askApproval: this client was already asked about today')
  }
  return put(ledger, id, {
    clientId: o.clientId,
    mode: o.mode,
    items: o.items,
    text: textOf(o.items),
    rev: 1,
    since: o.since,
    askedAt: now.toISOString(),
    expiresAt: approvalExpiry(now),
    status: 'waiting',
    received: [],
    cards: [],
  })
}

/** Saves where the card copies were posted. A copy without an id cannot be updated later, so it is left out. */
export function setApprovalCards(ledger: NudgeLedger, id: string, cards: ApprovalCard[]): NudgeLedger {
  const a = ledger.approvals?.[id]
  if (!a) throw new Error('setApprovalCards: no such approval')
  return put(ledger, id, { ...a, cards: cards.filter((c) => c.serviceUrl && c.conversationId && c.activityId) })
}

/** The approval if a click may still change it, else why not. */
function answerable(ledger: NudgeLedger, id: string, now: Date): NudgeApproval | ApprovalRefusal {
  const a = ledger.approvals?.[id]
  if (!a) return 'not_found'
  if (a.status !== 'waiting' && a.status !== 'approved') return 'already_answered'
  return approvalOver(a, now) ? 'expired' : a
}

/** "Approve and send" on the card showing text version `rev`. The job sends it later (startApprovedNudge). */
export function approveNudge(ledger: NudgeLedger, id: string, rev: number, by: ApprovalPerson, now: Date): ApprovalResult {
  const a = answerable(ledger, id, now)
  if (typeof a === 'string') return { ok: false, refusal: a }
  if (a.rev !== rev) return { ok: false, refusal: 'text_changed' }
  if (a.status === 'approved') return { ok: false, refusal: 'already_answered' }
  const approval: NudgeApproval = { ...a, status: 'approved', approvedBy: person(by), approvedAt: now.toISOString() }
  return { ok: true, ledger: put(ledger, id, approval), approval }
}

/**
 * "Already received" on one document: it leaves the message, and the new text waits for an approval of its own, even
 * when the old one was approved. With no document left, nothing is sent. The caller marks the follow-up done.
 */
export function removeReceived(ledger: NudgeLedger, id: string, followUpId: string, by: ApprovalPerson, now: Date): ApprovalResult {
  const a = answerable(ledger, id, now)
  if (typeof a === 'string') return { ok: false, refusal: a }
  if (!a.items.some((x) => x.followUpId === followUpId)) {
    return { ok: false, refusal: a.received.some((x) => x.followUpId === followUpId) ? 'already_answered' : 'not_found' }
  }
  const items = a.items.filter((x) => x.followUpId !== followUpId)
  const base: NudgeApproval = {
    ...a,
    items,
    rev: a.rev + 1,
    status: 'waiting',
    received: [...a.received, { followUpId, by: person(by), at: now.toISOString() }],
  }
  delete base.approvedBy
  delete base.approvedAt
  const approval: NudgeApproval = items.length ? { ...base, text: textOf(items) } : { ...base, status: 'not_sent', reason: 'all_received' }
  return { ok: true, ledger: put(ledger, id, approval), approval }
}

/** After this long past its expiry, one still 'sending' lost its result (the run died): nobody knows if it went out. */
const UNCONFIRMED_AFTER_MS = 10 * 60_000
export function sendUnconfirmed(a: NudgeApproval, now: Date): boolean {
  return a.status === 'sending' && now.getTime() >= Date.parse(a.expiresAt) + UNCONFIRMED_AFTER_MS
}

/**
 * Ends a waiting or approved one without a message (a check before sending failed), or a 'sending' one as
 * 'unconfirmed'. Throws when it is past that.
 */
export function closeApproval(ledger: NudgeLedger, id: string, reason: NotSentReason): NudgeLedger {
  const a = ledger.approvals?.[id]
  const open = reason === 'unconfirmed' ? a?.status === 'sending' : a?.status === 'waiting' || a?.status === 'approved'
  if (!a || !open) throw new Error('closeApproval: not open')
  return put(ledger, id, { ...a, status: 'not_sent', reason })
}

/**
 * Claims an approved reminder for sending: it must be approved, at the text version `rev` the caller sends, of this mode, not expired, and it must be office
 * hours. The nudge is claimed with the approved text in the same ledger write, so it is never sent twice.
 * Live drops the trial's nudges first, as the job does, so a trial reminder never blocks the real one.
 */
export function startApprovedNudge(ledger: NudgeLedger, id: string, rev: number, mode: TouchMode, now: Date): NudgeLedger {
  const a = ledger.approvals?.[id]
  if (!a || a.status !== 'approved') throw new Error('startApprovedNudge: not approved')
  if (a.rev !== rev) throw new Error('startApprovedNudge: the text has changed')
  if (a.mode !== mode) throw new Error('startApprovedNudge: approved in another mode')
  if (approvalOver(a, now) || !isOfficeHours(now)) throw new Error('startApprovedNudge: the approval has expired')
  const base = mode === 'live' ? nudgesWithoutShadow(ledger) : ledger
  return put(claimNudge(base, a.clientId, a.items, a.text, now, mode), id, { ...a, status: 'sending' })
}

/** Records how the send went, on the nudge and on the approval. A failed send is not tried again. */
export function finishApprovedNudge(ledger: NudgeLedger, id: string, outcome: NudgeOutcome): NudgeLedger {
  const a = ledger.approvals?.[id]
  if (!a || a.status !== 'sending') throw new Error('finishApprovedNudge: not being sent')
  const next: NudgeApproval = outcome.status === 'failed' ? { ...a, status: 'not_sent', reason: 'send_failed' } : { ...a, status: 'sent' }
  return put(recordNudge(ledger, a.items, outcome), id, next)
}
