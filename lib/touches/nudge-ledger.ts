// The nudges ledger (settings 'nudges_sent'): every client nudge and escalation alert per follow-up id. Pure helpers:
// parse, claim, record, prune, serialise. Never mutates. Same rule as the touches ledger: claim BEFORE sending, and a
// claimed nudge is never sent again, even if the send failed (a missed reminder is better than a duplicate).
import { emptyNudgeLedger, type NudgeEntry, type NudgeLedger, type SentNudge } from './nudge-plan'
import type { TouchMode } from './types'

export const NUDGES_LEDGER_KEY = 'nudges_sent'
/** Entries are kept this long after their last nudge or alert. */
export const NUDGE_LEDGER_KEEP_MS = 30 * 24 * 60 * 60_000

const MODES: readonly TouchMode[] = ['off', 'shadow', 'live']
const STATUSES: readonly SentNudge['status'][] = ['claimed', 'sent', 'shadow', 'failed']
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
  return { ledger: { version: 1, items }, readable }
}

export function serialiseNudgeLedger(ledger: NudgeLedger): string {
  return JSON.stringify({ version: 1, items: ledger.items })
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
  return { version: 1, items: next }
}

/** Adds a 'claimed' escalation alert for the item. Throws if it already has one. */
export function claimEscalation(ledger: NudgeLedger, clientId: string, followUpId: string, text: string, now: Date, mode: TouchMode): NudgeLedger {
  const existing = ledger.items[followUpId]
  if (existing && existing.clientId !== clientId) throw new Error(`claimEscalation: item ${followUpId} belongs to another client`)
  if (existing?.escalation) throw new Error(`claimEscalation: item ${followUpId} is already escalated`)
  const escalation: SentNudge = { at: now.toISOString(), n: 0, mode, status: 'claimed', text }
  return { version: 1, items: { ...ledger.items, [followUpId]: { clientId, nudges: existing?.nudges ?? [], escalation } } }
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
  return { version: 1, items: next }
}

export function recordEscalation(ledger: NudgeLedger, followUpId: string, r: NudgeOutcome): NudgeLedger {
  const entry = ledger.items[followUpId]
  if (!entry?.escalation) throw new Error(`recordEscalation: no escalation claimed for item ${followUpId}`)
  return { version: 1, items: { ...ledger.items, [followUpId]: { ...entry, escalation: withOutcome(entry.escalation, r) } } }
}

/** Drops entries whose latest nudge or alert is older than NUDGE_LEDGER_KEEP_MS. */
export function pruneNudgeLedger(ledger: NudgeLedger, now: Date): NudgeLedger {
  const cutoff = now.getTime() - NUDGE_LEDGER_KEEP_MS
  const items: Record<string, NudgeEntry> = {}
  for (const [key, e] of Object.entries(ledger.items)) {
    const times = [...e.nudges.map((x) => x.at), e.escalation?.at].filter((t): t is string => !!t).map(Date.parse)
    if (times.length && Math.max(...times) >= cutoff) items[key] = e
  }
  return { version: 1, items }
}

/** The ledger without what was only posted to Teams during the trial (live mode starts counting from zero). */
export function nudgesWithoutShadow(ledger: NudgeLedger): NudgeLedger {
  const items: Record<string, NudgeEntry> = {}
  for (const [key, e] of Object.entries(ledger.items)) {
    const nudges = e.nudges.filter((x) => x.mode !== 'shadow')
    const escalation = e.escalation && e.escalation.mode !== 'shadow' ? e.escalation : undefined
    if (nudges.length || escalation) items[key] = escalation ? { clientId: e.clientId, nudges, escalation } : { clientId: e.clientId, nudges }
  }
  return { version: 1, items }
}
