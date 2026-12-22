// The nudges ledger (settings 'nudges_sent'): every client nudge and escalation alert per follow-up id. Pure helpers:
// parse, claim, record, prune, serialise. Never mutates. Same rule as the touches ledger: claim BEFORE sending, and a
// claimed nudge is never sent again, even if the send failed (a missed reminder is better than a duplicate).
import type { ApprovalCard, ApprovalItem, ApprovalPerson, ApprovalStatus, NotSentReason, NudgeApproval } from './nudge-approval'
import { emptyNudgeLedger, type NudgeEntry, type NudgeLedger, type SentNudge } from './nudge-plan'
import type { TouchMode } from './types'

export const NUDGES_LEDGER_KEY = 'nudges_sent'
/** Entries are kept this long after their last nudge or alert. */
export const NUDGE_LEDGER_KEEP_MS = 30 * 24 * 60 * 60_000

const MODES: readonly TouchMode[] = ['off', 'shadow', 'live']
const STATUSES: readonly SentNudge['status'][] = ['claimed', 'sent', 'shadow', 'failed']
const APPROVAL_STATUSES: readonly ApprovalStatus[] = ['waiting', 'approved', 'sending', 'sent', 'not_sent']
const NOT_SENT_REASONS: readonly NotSentReason[] = [
  'all_received',
  'client_replied',
  'team_chased',
  'follow_up_closed',
  'already_messaged',
  'no_longer_due',
  'expired',
  'send_failed',
  'unconfirmed',
]
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function parseSent(v: unknown): SentNudge | null {
  if (!isRecord(v)) return null
  const { at, n, mode, status, text, providerId, error } = v
  if (typeof at !== 'string' || !ISO_DATE.test(at) || Number.isNaN(Date.parse(at))) return null
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return null
  if (typeof mode !== 'string' || !(MODES as readonly string[]).includes(mode)) return null
  if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) return null
  if (typeof text !== 'string') return null
  const out: SentNudge = { at, n, mode: mode as TouchMode, status: status as SentNudge['status'], text }
  if (typeof providerId === 'string') out.providerId = providerId
  if (typeof error === 'string') out.error = error
  return out
}

function parseEntry(v: unknown): NudgeEntry | null {
  if (!isRecord(v) || typeof v.clientId !== 'string' || !v.clientId || !Array.isArray(v.nudges)) return null
  const nudges = v.nudges.map(parseSent)
  if (nudges.some((x) => x === null)) return null
  const entry: NudgeEntry = { clientId: v.clientId, nudges: nudges as SentNudge[] }
  if (v.escalation !== undefined) {
    const e = parseSent(v.escalation)
    if (!e) return null
    entry.escalation = e
  }
  return entry
}

const isText = (v: unknown): v is string => typeof v === 'string' && v !== ''
const isIso = (v: unknown): v is string => typeof v === 'string' && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v))
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1

/** Every entry parsed, or null when it is not a list or one of them is bad. */
function parseList<T>(v: unknown, one: (x: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(v)) return null
  const out: T[] = []
  for (const x of v) {
    const parsed = isRecord(x) ? one(x) : null
    if (parsed === null) return null
    out.push(parsed)
  }
  return out
}

function parsePerson(v: unknown): ApprovalPerson | null {
  return isRecord(v) && isText(v.email) && typeof v.name === 'string' ? { email: v.email, name: v.name } : null
}

/** Strict: a bad approval makes the ledger unreadable, so nothing is sent on an approval we cannot read. */
function parseApproval(v: unknown): NudgeApproval | null {
  if (!isRecord(v) || !isText(v.clientId) || !isText(v.text) || !isCount(v.rev)) return null
  if (!isIso(v.since) || !isIso(v.askedAt) || !isIso(v.expiresAt)) return null
  if (!(MODES as readonly unknown[]).includes(v.mode) || !(APPROVAL_STATUSES as readonly unknown[]).includes(v.status)) return null
  const items = parseList<ApprovalItem>(v.items, (x) =>
    isText(x.followUpId) && isCount(x.n) && isText(x.phrase) && (x.holdUntil === undefined || isIso(x.holdUntil))
      ? { followUpId: x.followUpId, n: x.n, phrase: x.phrase, ...(isIso(x.holdUntil) ? { holdUntil: x.holdUntil } : {}) }
      : null,
  )
  const received = parseList<NudgeApproval['received'][number]>(v.received, (x) => {
    const by = parsePerson(x.by)
    return isText(x.followUpId) && by && isIso(x.at) ? { followUpId: x.followUpId, by, at: x.at } : null
  })
  const cards = parseList<ApprovalCard>(v.cards, (x) =>
    isText(x.serviceUrl) && isText(x.conversationId) && isText(x.activityId)
      ? { serviceUrl: x.serviceUrl, conversationId: x.conversationId, activityId: x.activityId }
      : null,
  )
  if (!items || !received || !cards) return null
  const status = v.status as ApprovalStatus
  const out: NudgeApproval = {
    clientId: v.clientId,
    mode: v.mode as TouchMode,
    items,
    text: v.text,
    rev: v.rev,
    since: v.since,
    askedAt: v.askedAt,
    expiresAt: v.expiresAt,
    status,
    received,
    cards,
  }
  if (v.approvedBy !== undefined || v.approvedAt !== undefined) {
    const by = parsePerson(v.approvedBy)
    if (!by || !isIso(v.approvedAt)) return null
    out.approvedBy = by
    out.approvedAt = v.approvedAt
  }
  if (v.reason !== undefined) {
    if (!(NOT_SENT_REASONS as readonly unknown[]).includes(v.reason)) return null
    out.reason = v.reason as NotSentReason
  }
  // Approved, being sent or sent always names who approved it, and only a finished one may have no documents left.
  if ((status === 'approved' || status === 'sending' || status === 'sent') && !out.approvedBy) return null
  if (items.length === 0 && status !== 'not_sent') return null
  return out
}

/** Reads the stored ledger. `readable` is false when the value is not empty but not every entry could be read. */
export function parseNudgeLedger(value: string | null | undefined): { ledger: NudgeLedger; readable: boolean } {
  if (typeof value !== 'string' || !value.trim()) return { ledger: emptyNudgeLedger(), readable: true }
  let raw: unknown
  try {
    raw = JSON.parse(value)
  } catch {
    return { ledger: emptyNudgeLedger(), readable: false }
  }
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.items)) return { ledger: emptyNudgeLedger(), readable: false }
  const items: Record<string, NudgeEntry> = {}
  let readable = true
  for (const [key, v] of Object.entries(raw.items)) {
    const entry = parseEntry(v)
    if (entry) items[key] = entry
    else readable = false
  }
  const ledger: NudgeLedger = { version: 1, items }
  if (raw.approvals !== undefined) {
    if (!isRecord(raw.approvals)) return { ledger, readable: false }
    const approvals: Record<string, NudgeApproval> = {}
    for (const [key, v] of Object.entries(raw.approvals)) {
      const approval = parseApproval(v)
      if (approval) approvals[key] = approval
      else readable = false
    }
    ledger.approvals = approvals
  }
  return { ledger, readable }
}

export function serialiseNudgeLedger(ledger: NudgeLedger): string {
  return JSON.stringify({ version: 1, items: ledger.items, approvals: ledger.approvals })
}

/**
 * Adds a 'claimed' nudge for every item it names (the same text on each). Throws if an item already has a nudge with
 * that number, or belongs to another client.
 */
export function claimNudge(
  ledger: NudgeLedger,
  clientId: string,
  items: { followUpId: string; n: number }[],
  text: string,
  now: Date,
  mode: TouchMode,
): NudgeLedger {
  const next = { ...ledger.items }
  for (const it of items) {
    const existing = next[it.followUpId]
    if (existing && existing.clientId !== clientId) throw new Error(`claimNudge: item ${it.followUpId} belongs to another client`)
    if (existing?.nudges.some((x) => x.n === it.n)) throw new Error(`claimNudge: nudge ${it.n} already in the ledger for item ${it.followUpId}`)
    const nudge: SentNudge = { at: now.toISOString(), n: it.n, mode, status: 'claimed', text }
    next[it.followUpId] = existing ? { ...existing, nudges: [...existing.nudges, nudge] } : { clientId, nudges: [nudge] }
  }
  return { ...ledger, items: next }
}

/** Adds a 'claimed' escalation alert for the item. Throws if it already has one. */
export function claimEscalation(ledger: NudgeLedger, clientId: string, followUpId: string, text: string, now: Date, mode: TouchMode): NudgeLedger {
  const existing = ledger.items[followUpId]
  if (existing && existing.clientId !== clientId) throw new Error(`claimEscalation: item ${followUpId} belongs to another client`)
  if (existing?.escalation) throw new Error(`claimEscalation: item ${followUpId} is already escalated`)
  const escalation: SentNudge = { at: now.toISOString(), n: 0, mode, status: 'claimed', text }
  return { ...ledger, items: { ...ledger.items, [followUpId]: { clientId, nudges: existing?.nudges ?? [], escalation } } }
}

export type NudgeOutcome = { status: 'sent' | 'shadow' | 'failed'; providerId?: string; error?: string }

function withOutcome(s: SentNudge, r: NudgeOutcome): SentNudge {
  const out: SentNudge = { at: s.at, n: s.n, mode: s.mode, status: r.status, text: s.text }
  if (r.providerId !== undefined) out.providerId = r.providerId
  if (r.error !== undefined) out.error = r.error
  return out
}

/** Records how a claimed nudge went, on every item it named. Throws if one of them has no such claimed nudge. */
export function recordNudge(ledger: NudgeLedger, items: { followUpId: string; n: number }[], r: NudgeOutcome): NudgeLedger {
  const next = { ...ledger.items }
  for (const it of items) {
    const entry = next[it.followUpId]
    const idx = entry?.nudges.findIndex((x) => x.n === it.n) ?? -1
    if (!entry || idx < 0) throw new Error(`recordNudge: no nudge ${it.n} claimed for item ${it.followUpId}`)
    const nudges = entry.nudges.map((x, i) => (i === idx ? withOutcome(x, r) : x))
    next[it.followUpId] = { ...entry, nudges }
  }
  return { ...ledger, items: next }
}

export function recordEscalation(ledger: NudgeLedger, followUpId: string, r: NudgeOutcome): NudgeLedger {
  const entry = ledger.items[followUpId]
  if (!entry?.escalation) throw new Error(`recordEscalation: no escalation claimed for item ${followUpId}`)
  return { ...ledger, items: { ...ledger.items, [followUpId]: { ...entry, escalation: withOutcome(entry.escalation, r) } } }
}

/** Drops entries whose latest nudge or alert, and approvals whose card, is older than NUDGE_LEDGER_KEEP_MS. */
export function pruneNudgeLedger(ledger: NudgeLedger, now: Date): NudgeLedger {
  const cutoff = now.getTime() - NUDGE_LEDGER_KEEP_MS
  const items: Record<string, NudgeEntry> = {}
  for (const [key, e] of Object.entries(ledger.items)) {
    const times = [...e.nudges.map((x) => x.at), e.escalation?.at].filter((t): t is string => !!t).map(Date.parse)
    if (times.length && Math.max(...times) >= cutoff) items[key] = e
  }
  return withApprovals(ledger, items, (a) => Date.parse(a.askedAt) >= cutoff)
}

function withApprovals(ledger: NudgeLedger, items: Record<string, NudgeEntry>, keep: (a: NudgeApproval) => boolean): NudgeLedger {
  if (!ledger.approvals) return { version: 1, items }
  return { version: 1, items, approvals: Object.fromEntries(Object.entries(ledger.approvals).filter(([, a]) => keep(a))) }
}

/** The ledger without what was only posted to Teams during the trial (live mode starts counting from zero). */
export function nudgesWithoutShadow(ledger: NudgeLedger): NudgeLedger {
  const items: Record<string, NudgeEntry> = {}
  for (const [key, e] of Object.entries(ledger.items)) {
    const nudges = e.nudges.filter((x) => x.mode !== 'shadow')
    const escalation = e.escalation && e.escalation.mode !== 'shadow' ? e.escalation : undefined
    if (nudges.length || escalation) items[key] = escalation ? { clientId: e.clientId, nudges, escalation } : { clientId: e.clientId, nudges }
  }
  return withApprovals(ledger, items, (a) => a.mode !== 'shadow')
}
