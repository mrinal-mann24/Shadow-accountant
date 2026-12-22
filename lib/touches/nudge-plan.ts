// Client nudges: which open document asks get a polite WhatsApp reminder in the client's main group now. Pure and
// client-safe (no server imports), so it is unit tested. Wording: nudge-text.ts. Job: nudge-job.ts.
// Plan: specs/pilot-changes-2026-12-03.md part 4. Agreed in chat on 3 Dec 2026: documents only, a nudge when the
// client has not replied 24 hours after our ask (was 1 office hour until 7 Dec), at most 2 nudges per item, then the
// intern and senior are alerted.

import { isOfficeHours, OFFICE_OPEN_MIN } from './templates'
import type { NudgeApproval } from './nudge-approval'
import type { TouchMessage, TouchMode } from './types'

/** A nudge is due this long after the ask, the last nudge or the team's own chase of the item. */
// 7 Dec 2026 (decided in chat): 24 hours, not 1 office hour. Ayurpet got a reminder an hour after our own message had
// asked for the same purchase invoices. If we asked (or chased, or nudged) within the last 24 hours, no reminder.
export const NUDGE_GAP_MS = 24 * 60 * 60_000
/** Nudges per item. After the last one has waited NUDGE_GAP_MS with no reply, the item is escalated. */
export const MAX_NUDGES_PER_ITEM = 2
/** Items named in one nudge message (oldest first); the rest wait for another day. */
export const MAX_ITEMS_PER_NUDGE = 3
/** An ask with no nudge for this long (since the ask, the agreed date or the last nudge) is left to the team. */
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
   * due_at moved from its default), or a reminder time the team set. No nudge or escalation before its reminderTime;
   * at that time the reminder is due, and a client message from before it (the one that gave the ETA) no longer
   * counts as a response.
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
export type NudgeLedger = {
  version: 1
  items: Record<string, NudgeEntry>
  /** Reminders a person was asked to approve, by approval id (nudge-approval.ts). */
  approvals?: Record<string, NudgeApproval>
}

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
  /** Follow-ups in an open approval, with the agreed date (holdUntil) they were asked about. */
  askedHold?: Map<string, string>
}

export function emptyNudgeLedger(): NudgeLedger {
  return { version: 1, items: {} }
}

// ---------------------------------------------------------------- dates (IST office hours, Monday to Friday)

const IST_OFFSET_MS = 330 * 60_000

function time(iso: string): number {
  return typeof iso === 'string' ? Date.parse(iso) : NaN
}

/** 19:00 IST: the time a follow-up deadline gets when only a day is known (client ETA, team note, Extend). */
const DAY_ONLY_MIN = 19 * 60

/**
 * When to remind for an agreed date (8 Dec 2026, decided in chat). A day-only date (19:00 IST: a client ETA such as
 * "by the 10th", a team note, Extend) is reminded that morning at office open, 09:30 IST, so before 10 AM. Any other
 * time is one the team picked ("Remind on"), used as it is.
 */
export function reminderTime(holdMs: number): number {
  const ist = holdMs + IST_OFFSET_MS
  const minOfDay = (ist - Math.floor(ist / 86_400_000) * 86_400_000) / 60_000
  return minOfDay === DAY_ONLY_MIN ? holdMs - (DAY_ONLY_MIN - OFFICE_OPEN_MIN) * 60_000 : holdMs
}

/** True when an agreed date carries a time the team picked ("Remind client on", Set reminder in Teams), not a day only. */
export function isTeamSetTime(holdMs: number): boolean {
  return Number.isFinite(holdMs) && reminderTime(holdMs) === holdMs
}

/** YYYY-MM-DD of an instant in IST. */
export function istDay(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10)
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

/** The nudges already recorded for an item (claimed, sent, trial or failed), oldest first. */
export function attempts(ledger: NudgeLedger, followUpId: string): SentNudge[] {
  const nudges = ledger.items[followUpId]?.nudges ?? []
  return [...nudges].filter((x) => !Number.isNaN(time(x.at))).sort((a, b) => time(a.at) - time(b.at))
}

/**
 * Plans at most one nudge per client's main group for this run, and the escalations. Per item, in order:
 *   - skip sensitive items, asks before startAt, and asks with nothing sent for NUDGE_MAX_AGE_MS;
 *   - an agreed date (holdUntil: client ETA, team note after a call, Extend, a team-set time) is reminded at
 *     reminderTime (09:30 IST on a day-only date, else the time set), or at the end of the day when the date was
 *     agreed that same day; nothing before it, and once it comes the reminder is due at once;
 *   - otherwise the reference time is the latest of the ask, the last nudge and a team message that chases the item
 *     itself;
 *   - any client message in the group after the reference time means the client responded: no nudge, no escalation
 *     (the team reads the reply; the follow-ups job closes the item when it delivers the document);
 *   - due once NUDGE_GAP_MS (24 hours) has passed since the reference time;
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
      const holdMs = it.holdUntil ? time(it.holdUntil) : -Infinity
      const hold = Number.isNaN(holdMs) ? -Infinity : holdMs
      // A time the team picked is an explicit request to remind, so it is honoured even for an ask from before nudges
      // started for this client. A client ETA or Extend on such an old ask still never starts a chase.
      if (askedMs < startMs && !isTeamSetTime(hold)) {
        skipped.push({ followUpId: it.followUpId, reason: 'asked before nudges started' })
        continue
      }
      // An agreed date (client ETA, team note after a call, Extend, a team-set time): nothing before its reminder time.
      const sent = attempts(i.ledger, it.followUpId)
      const lastNudgeMs = sent.length ? time(sent[sent.length - 1].at) : -Infinity
      let remindAt = hold === -Infinity ? -Infinity : reminderTime(hold)
      // "Will send today": the date was agreed on the day itself, so the morning reminder would land before or just
      // after the promise. Wait for the end of that day instead (then the next office morning).
      // Not once the team was asked about this date: a later "good morning" must not undo that question or its approval.
      // A date moved after the question ("they will send it today") is a new date, so it does wait.
      const alreadyAsked = it.holdUntil !== undefined && i.askedHold?.get(it.followUpId) === it.holdUntil
      if (
        !alreadyAsked &&
        remindAt < hold &&
        sent.length === 0 &&
        msgs.some((m) => time(m.at) > askedMs && time(m.at) < hold && istDay(time(m.at)) === istDay(hold))
      ) {
        remindAt = hold
      }
      if (remindAt > nowMs) {
        skipped.push({ followUpId: it.followUpId, reason: 'waiting for the agreed date' })
        continue
      }
      if (sent.length >= MAX_NUDGES_PER_ITEM) {
        const fromMs = Math.max(lastNudgeMs, remindAt)
        if (i.ledger.items[it.followUpId]?.escalation) skipped.push({ followUpId: it.followUpId, reason: 'already escalated' })
        else if (repliedAfter(fromMs)) skipped.push({ followUpId: it.followUpId, reason: 'client replied' })
        else if (fromMs + NUDGE_GAP_MS <= nowMs) escalate.push({ followUpId: it.followUpId, clientId, item: it.item })
        else skipped.push({ followUpId: it.followUpId, reason: 'max nudges, waiting to escalate' })
        continue
      }
      // Also after a first nudge: a second one nobody approved is not asked about for ever (specs/followup-approval.md).
      if (nowMs - Math.max(askedMs, remindAt, lastNudgeMs) > NUDGE_MAX_AGE_MS) {
        skipped.push({ followUpId: it.followUpId, reason: 'too old' })
        continue
      }
      const chases = teamMsgs
        .filter((m) => time(m.at) > askedMs && !isReceiptAck(m.body) && mentionsItem(m.body, it.item))
        .map((m) => time(m.at))
      const lastChaseMs = Math.max(-Infinity, ...chases)
      const anchorMs = Math.max(askedMs, lastNudgeMs, lastChaseMs)
      if (remindAt > anchorMs) {
        // The agreed reminder time has come and nothing newer happened: remind now (a client message from before it,
        // such as the one that gave the ETA, does not count).
        if (repliedAfter(remindAt)) skipped.push({ followUpId: it.followUpId, reason: 'client replied' })
        else due.push({ it, askedMs, refMs: remindAt, n: sent.length + 1 })
        continue
      }
      if (repliedAfter(anchorMs)) {
        skipped.push({ followUpId: it.followUpId, reason: 'client replied' })
        continue
      }
      if (anchorMs + NUDGE_GAP_MS > nowMs) {
        skipped.push({ followUpId: it.followUpId, reason: anchorMs === lastChaseMs ? 'team chased it' : 'not due yet' })
        continue
      }
      due.push({ it, askedMs, refMs: anchorMs, n: sent.length + 1 })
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
