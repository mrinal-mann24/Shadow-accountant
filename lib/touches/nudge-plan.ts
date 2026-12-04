// Client nudges: which open document asks get a polite WhatsApp reminder in the client's main group now. Pure and
// client-safe (no server imports), so it is unit tested. Wording: nudge-text.ts. Job: nudge-job.ts.
// Plan: specs/pilot-changes-2026-12-03.md part 4. Agreed in chat on 3 Dec 2026: documents only, a nudge when the
// client has not replied 1 office hour after our ask, at most 2 nudges per item, then the intern and senior are alerted.

import { isOfficeHours, OFFICE_CLOSE_MIN, OFFICE_OPEN_MIN } from './templates'
import type { TouchMessage, TouchMode } from './types'

/** A nudge is due this many office minutes after the ask, the last nudge or the team's own chase of the item. */
export const NUDGE_WAIT_OFFICE_MIN = 60
/** Nudges per item. After the last one has waited NUDGE_WAIT_OFFICE_MIN with no reply, the item is escalated. */
export const MAX_NUDGES_PER_ITEM = 2
/** Items named in one nudge message (oldest first); the rest wait for another day. */
export const MAX_ITEMS_PER_NUDGE = 3
/** An ask older than this, never nudged, is left to the team (stale or history). */
export const NUDGE_MAX_AGE_MS = 7 * 24 * 60 * 60_000

/** One open document ask (public.follow_ups, kind 'document', status 'open') of an enabled client. */
export type NudgeItem = {
  followUpId: string
  clientId: string
  /** follow_ups.item: the model's short note of what we asked for. */
  item: string
  /** Time of the team message that asked for it (ISO). */
  askedAt: string
  /**
   * An agreed date (ISO): the client's ETA from WhatsApp, a team note after a call, or the Extend button (follow_ups
   * due_at moved from its default). No nudge or escalation before it; after it the wait starts again from it, and a
   * client message from before it (the one that gave the ETA) no longer counts as a response.
   */
  holdUntil?: string
}

/** One nudge or escalation recorded in the ledger. A claimed or failed one still counts, so it is never sent twice. */
export type SentNudge = {
  /** When it was claimed (ISO). */
  at: string
  /** 1 for the first nudge on the item, 2 for the second. 0 for the escalation alert. */
  n: number
  mode: TouchMode
  status: 'claimed' | 'sent' | 'shadow' | 'failed'
  /** The message (shared by every item it named). */
  text: string
  providerId?: string
  error?: string
}

export type NudgeEntry = { clientId: string; nudges: SentNudge[]; escalation?: SentNudge }

/** settings 'nudges_sent', written by the nudges job: nudges and the escalation per follow-up id. */
export type NudgeLedger = { version: 1; items: Record<string, NudgeEntry> }

export type PlannedNudge = {
  clientId: string
  /** The items to name, oldest ask first, each with the number this nudge will be for it. */
  items: { followUpId: string; item: string; n: number }[]
  /** Latest of the items' reference times (ask, last nudge, team chase): the re-check before sending starts here. */
  since: string
}

export type NudgeSkip = { followUpId: string; reason: string }

export type NudgePlan = {
  planned: PlannedNudge[]
  /** Items nudged MAX_NUDGES_PER_ITEM times with no reply after the wait: alert the intern, then the senior. */
  escalate: { followUpId: string; clientId: string; item: string }[]
  skipped: NudgeSkip[]
}

export type NudgePlanInput = {
  now: Date
  /** Asks before this time never get a nudge (no backfill when nudges are switched on). */
  startAt: string
  items: NudgeItem[]
  /** Messages of the same clients' main groups since the oldest ask, any order. Our own automatic ones: from 'touch'. */
  messages: TouchMessage[]
  ledger: NudgeLedger
}

export function emptyNudgeLedger(): NudgeLedger {
  return { version: 1, items: {} }
}

// ---------------------------------------------------------------- dates (IST office hours, Monday to Friday)

const IST_OFFSET_MS = 330 * 60_000
const DAY_MS = 86_400_000
const MIN_MS = 60_000

function time(iso: string): number {
  return typeof iso === 'string' ? Date.parse(iso) : NaN
}

/** YYYY-MM-DD of an instant in IST. */
export function istDay(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10)
}

/**
 * The instant `minutes` office minutes after `fromMs`, counting only Monday to Friday, 09:30 to 18:30 IST (the
 * touches office hours; no holiday list yet). An ask at 18:00 with a 60 minute wait is due at 10:00 the next working
 * day; an ask on Saturday is due at 10:30 on Monday.
 */
export function addOfficeMinutes(fromMs: number, minutes: number): number {
  let ist = fromMs + IST_OFFSET_MS
  let left = minutes
  for (let guard = 0; guard < 400; guard++) {
    const dayStart = Math.floor(ist / DAY_MS) * DAY_MS
    const weekday = new Date(dayStart).getUTCDay()
    const open = dayStart + OFFICE_OPEN_MIN * MIN_MS
    const close = dayStart + OFFICE_CLOSE_MIN * MIN_MS
    if (weekday === 0 || weekday === 6 || ist >= close) {
      ist = dayStart + DAY_MS + OFFICE_OPEN_MIN * MIN_MS
      continue
    }
    if (ist < open) ist = open
    if (left <= 0) return ist - IST_OFFSET_MS
    const room = (close - ist) / MIN_MS
    if (left <= room) return ist + left * MIN_MS - IST_OFFSET_MS
    left -= room
    ist = close
  }
  return Infinity
}

// ---------------------------------------------------------------- items

/**
 * Items Shadow never chases on its own: logins, passwords, OTPs and PINs (credentials are never asked for on the
 * group by a machine), payments and fees (money is the team's call), and identity documents (a person asks for these).
 */
const SENSITIVE =
  /(?<![\p{L}\p{N}])(otp|passwords?|passcode|pin|mpin|logins?|log-in|credentials?|user\s?ids?|usernames?|payments?|pay|paid|fees?|dues|aadhaa?r|pan\s?card|passport|kyc)(?![\p{L}\p{N}])/iu

export function isSensitiveItem(item: string): boolean {
  return SENSITIVE.test(item.normalize('NFKC'))
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'from', 'with', 'all', 'any', 'our', 'your', 'you', 'this', 'that', 'these', 'those', 'please',
  'pls', 'kindly', 'share', 'send', 'sent', 'upload', 'uploaded', 'drive', 'google', 'copy', 'copies', 'available',
  'updated', 'latest', 'details', 'month', 'monthly', 'data', 'file', 'files', 'document', 'documents', 'of', 'to', 'on',
])

/** Words of an item that say what it is ("bank", "statement", "november"), lowercased, plural s removed. */
export function itemWords(text: string): string[] {
  const words = text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))
  return [...new Set(words)]
}

/**
 * True when a team message chases the item itself: it has at least 2 of the item's words (or the only one, when the
 * item has a single word). A rough match on purpose: a missed chase only brings a nudge earlier by the team's chase.
 */
export function mentionsItem(body: string, item: string): boolean {
  const want = itemWords(item)
  if (want.length === 0) return false
  const have = new Set(itemWords(body))
  const hits = want.filter((w) => have.has(w)).length
  return hits >= Math.min(2, want.length)
}

const RECEIPT_ACK = /(?<![\p{L}])(thanks?|thank\s+you|thx|tq)(?![\p{L}])[^.?!\n]{0,20}(?<![\p{L}])for\s+(sharing|sending)(?![\p{L}])|(?<![\p{L}])(received|got\s+the)(?![\p{L}])/iu
const STILL_WANTED = /n['’]t(?![\p{L}])|(?<![\p{L}])(not|yet|pending|still|please|pls|kindly|share|send|missing)(?![\p{L}])|\?/iu

/**
 * True when a team message confirms we received something ("Thanks for sharing the bank statements", "Received the
 * invoices"), not a chase. 4 Dec 2026, Ayurpet: "Thanks for sharing the Bank Statements" was read as a chase, so the
 * client got a reminder for the statement they had just sent. "Not received yet, please share" is still a chase.
 */
export function isReceiptAck(body: string | null | undefined): boolean {
  const t = (body ?? '').normalize('NFKC')
  return RECEIPT_ACK.test(t) && !STILL_WANTED.test(t)
}

// ---------------------------------------------------------------- plan

function attempts(ledger: NudgeLedger, followUpId: string): SentNudge[] {
  const nudges = ledger.items[followUpId]?.nudges ?? []
  return [...nudges].filter((x) => !Number.isNaN(time(x.at))).sort((a, b) => time(a.at) - time(b.at))
}

/**
 * Plans at most one nudge per client's main group for this run, and the escalations. Per item, in order:
 *   - skip sensitive items and asks before startAt; never start on an ask older than NUDGE_MAX_AGE_MS;
 *   - nothing before an agreed date (holdUntil: client ETA, team note after a call, Extend);
 *   - the reference time is the latest of the ask, the last nudge, a team message that chases the item itself and
 *     the agreed date;
 *   - any client message in the group after the reference time means the client responded: no nudge, no escalation
 *     (the team reads the reply; the follow-ups job closes the item when it delivers the document);
 *   - due once NUDGE_WAIT_OFFICE_MIN office minutes have passed since the reference time;
 *   - after MAX_NUDGES_PER_ITEM nudges, escalate once (a Teams alert, any hour) instead.
 * Per group: only in office hours, at most one nudge per IST day, naming at most MAX_ITEMS_PER_NUDGE items.
 * Skip reasons never include item or message text.
 */
export function planNudges(i: NudgePlanInput): NudgePlan {
  const planned: PlannedNudge[] = []
  const escalate: NudgePlan['escalate'] = []
  const skipped: NudgeSkip[] = []
  const nowMs = i.now.getTime()
  const startMs = time(i.startAt)
  const office = isOfficeHours(i.now)
  const today = istDay(nowMs)

  const byClient = new Map<string, NudgeItem[]>()
  for (const it of i.items) {
    if (!it?.followUpId || !it.clientId) continue
    const list = byClient.get(it.clientId) ?? []
    if (!list.some((x) => x.followUpId === it.followUpId)) list.push(it)
    byClient.set(it.clientId, list)
  }

  for (const [clientId, items] of byClient) {
    const msgs = i.messages.filter((m) => m.clientId === clientId && !Number.isNaN(time(m.at)))
    const teamMsgs = msgs.filter((m) => m.from === 'team')
    const clientTimes = msgs.filter((m) => m.from === 'client').map((m) => time(m.at))
    const repliedAfter = (ms: number) => clientTimes.some((t) => t > ms)
    const nudgedToday = Object.values(i.ledger.items).some(
      (e) => e.clientId === clientId && e.nudges.some((x) => !Number.isNaN(time(x.at)) && istDay(time(x.at)) === today),
    )

    const due: { it: NudgeItem; askedMs: number; refMs: number; n: number }[] = []
    for (const it of items) {
      const askedMs = time(it.askedAt)
      if (Number.isNaN(askedMs) || Number.isNaN(startMs)) {
        skipped.push({ followUpId: it.followUpId, reason: 'bad time' })
        continue
      }
      if (isSensitiveItem(it.item)) {
        skipped.push({ followUpId: it.followUpId, reason: 'sensitive item' })
        continue
      }
      // Our team already confirmed receiving it ("Thanks for sharing the bank statements"): never chase or escalate it,
      // even while the follow-ups job has not closed the item yet.
      if (teamMsgs.some((m) => time(m.at) > askedMs && isReceiptAck(m.body) && mentionsItem(m.body, it.item))) {
        skipped.push({ followUpId: it.followUpId, reason: 'team confirmed received' })
        continue
      }
      if (askedMs < startMs) {
        skipped.push({ followUpId: it.followUpId, reason: 'asked before nudges started' })
        continue
      }
      // An agreed date (client ETA, team note after a call, Extend): nothing before it, the wait restarts from it.
      const holdMs = it.holdUntil ? time(it.holdUntil) : -Infinity
      const hold = Number.isNaN(holdMs) ? -Infinity : holdMs
      if (hold > nowMs) {
        skipped.push({ followUpId: it.followUpId, reason: 'waiting for the agreed date' })
        continue
      }
      const sent = attempts(i.ledger, it.followUpId)
      const lastNudgeMs = sent.length ? time(sent[sent.length - 1].at) : -Infinity
      if (sent.length >= MAX_NUDGES_PER_ITEM) {
        const fromMs = Math.max(lastNudgeMs, hold)
        if (i.ledger.items[it.followUpId]?.escalation) skipped.push({ followUpId: it.followUpId, reason: 'already escalated' })
        else if (repliedAfter(fromMs)) skipped.push({ followUpId: it.followUpId, reason: 'client replied' })
        else if (addOfficeMinutes(fromMs, NUDGE_WAIT_OFFICE_MIN) <= nowMs) escalate.push({ followUpId: it.followUpId, clientId, item: it.item })
        else skipped.push({ followUpId: it.followUpId, reason: 'max nudges, waiting to escalate' })
        continue
      }
      if (sent.length === 0 && nowMs - Math.max(askedMs, hold) > NUDGE_MAX_AGE_MS) {
        skipped.push({ followUpId: it.followUpId, reason: 'too old' })
        continue
      }
      const chases = teamMsgs
        .filter((m) => time(m.at) > askedMs && !isReceiptAck(m.body) && mentionsItem(m.body, it.item))
        .map((m) => time(m.at))
      const lastChaseMs = Math.max(-Infinity, ...chases)
      const refMs = Math.max(askedMs, lastNudgeMs, lastChaseMs, hold)
      if (repliedAfter(refMs)) {
        skipped.push({ followUpId: it.followUpId, reason: 'client replied' })
        continue
      }
      if (addOfficeMinutes(refMs, NUDGE_WAIT_OFFICE_MIN) > nowMs) {
        const reason = refMs === hold ? 'agreed date passed, waiting' : refMs === lastChaseMs ? 'team chased it' : 'not due yet'
        skipped.push({ followUpId: it.followUpId, reason })
        continue
      }
      due.push({ it, askedMs, refMs, n: sent.length + 1 })
    }

    if (due.length === 0) continue
    const groupReason = !office ? 'after hours' : nudgedToday ? 'already nudged today' : null
    if (groupReason) {
      for (const d of due) skipped.push({ followUpId: d.it.followUpId, reason: groupReason })
      continue
    }
    due.sort((a, b) => a.askedMs - b.askedMs)
    const chosen = due.slice(0, MAX_ITEMS_PER_NUDGE)
    for (const d of due.slice(MAX_ITEMS_PER_NUDGE)) skipped.push({ followUpId: d.it.followUpId, reason: 'item limit, next day' })
    planned.push({
      clientId,
      items: chosen.map((d) => ({ followUpId: d.it.followUpId, item: d.it.item, n: d.n })),
      since: new Date(Math.max(...chosen.map((d) => d.refMs))).toISOString(),
    })
  }
  return { planned, escalate, skipped }
}
