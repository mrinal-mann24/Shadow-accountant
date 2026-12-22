// The touches ledger (settings 'touches_sent') and the enabled-clients setting (settings 'touches_enabled').
// Pure helpers: parse, claim, record, prune, serialise. Every function returns new objects and never mutates.
// Spec: specs/touches-v1.md (Idempotency). Ledger keys are askIds (the id of the ask's first client message).
import {
  LEDGER_KEEP_MS,
  TOUCH_LABELS,
  type Ledger,
  type LedgerEntry,
  type PlannedTouch,
  type SentTouch,
  type TouchKind,
  type TouchMode,
  type TouchesEnabled,
} from './types'

const MODES: readonly TouchMode[] = ['off', 'shadow', 'live']
const STATUSES: readonly SentTouch['status'][] = ['claimed', 'sent', 'shadow', 'failed']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

export function emptyLedger(): Ledger {
  return { version: 1, asks: {} }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isValidTime(v: unknown): v is string {
  return typeof v === 'string' && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v))
}

function parseSentTouch(v: unknown): SentTouch | null {
  if (!isRecord(v)) return null
  const { at, messageId, label, text, mode, status, providerId, error } = v
  if (!isValidTime(at)) return null
  if (typeof messageId !== 'string' || !messageId) return null
  if (typeof label !== 'string' || !(TOUCH_LABELS as readonly string[]).includes(label)) return null
  if (typeof text !== 'string') return null
  if (typeof mode !== 'string' || !(MODES as readonly string[]).includes(mode)) return null
  if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) return null
  const out: SentTouch = {
    at,
    messageId,
    label: label as SentTouch['label'],
    text,
    mode: mode as TouchMode,
    status: status as SentTouch['status'],
  }
  if (typeof providerId === 'string') out.providerId = providerId
  if (typeof error === 'string') out.error = error
  return out
}

function parseEntry(key: string, v: unknown): LedgerEntry | null {
  if (!isRecord(v)) return null
  const { clientId, askId, first, holding } = v
  if (typeof clientId !== 'string' || !clientId) return null
  if (typeof askId !== 'string' || askId !== key) return null
  const entry: LedgerEntry = { clientId, askId }
  if (first !== undefined) {
    const t = parseSentTouch(first)
    if (!t) return null
    entry.first = t
  }
  if (holding !== undefined) {
    const t = parseSentTouch(holding)
    if (!t) return null
    entry.holding = t
  }
  return entry
}

/**
 * Reads the stored ledger. Bad JSON or a bad top-level shape gives an empty ledger; a single malformed entry is
 * dropped and the rest are kept.
 */
export function parseLedger(value: string | null | undefined): Ledger {
  if (typeof value !== 'string' || !value.trim()) return emptyLedger()
  let raw: unknown
  try {
    raw = JSON.parse(value)
  } catch {
    return emptyLedger()
  }
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.asks)) return emptyLedger()
  const asks: Record<string, LedgerEntry> = {}
  for (const [key, v] of Object.entries(raw.asks)) {
    const entry = parseEntry(key, v)
    if (entry) asks[key] = entry
  }
  return { version: 1, asks }
}

/**
 * Reads settings 'touches_enabled'. Anything bad (bad JSON, a client id that is not a uuid, a missing or invalid
 * enabledAt) gives null, which means no client is enabled (fail closed).
 */
export function parseEnabled(value: string | null | undefined): TouchesEnabled | null {
  if (typeof value !== 'string' || !value.trim()) return null
  let raw: unknown
  try {
    raw = JSON.parse(value)
  } catch {
    return null
  }
  if (!isRecord(raw)) return null
  const { clientIds, enabledAt, nudgesFrom, nudgesClientIds } = raw
  if (!Array.isArray(clientIds)) return null
  if (!clientIds.every((id): id is string => typeof id === 'string' && UUID.test(id))) return null
  if (!isValidTime(enabledAt)) return null
  const out: TouchesEnabled = { clientIds: [...new Set(clientIds)], enabledAt }
  // Optional and separate: a bad value only turns nudges off, never touches.
  if (isValidTime(nudgesFrom)) out.nudgesFrom = nudgesFrom
  if (nudgesClientIds !== undefined) {
    const valid = Array.isArray(nudgesClientIds) && nudgesClientIds.every((id): id is string => typeof id === 'string' && UUID.test(id))
    out.nudgesClientIds = valid ? [...new Set(nudgesClientIds)] : []
  }
  return out
}

/** The clients that may get nudges: clientIds, limited to nudgesClientIds when it is set. */
export function nudgeClientIds(enabled: TouchesEnabled): string[] {
  const only = enabled.nudgesClientIds
  return only ? enabled.clientIds.filter((id) => only.includes(id)) : enabled.clientIds
}

/**
 * Adds a 'claimed' first or holding touch for the planned ask. Written to the store before sending. Throws if that
 * touch is already in the ledger (a claimed touch is never sent again) or the ask belongs to another client.
 */
export function claimTouch(ledger: Ledger, p: PlannedTouch, now: Date, mode: TouchMode): Ledger {
  const existing = ledger.asks[p.askId]
  if (existing && existing.clientId !== p.clientId) {
    throw new Error(`claimTouch: ask ${p.askId} belongs to another client`)
  }
  if (existing?.[p.kind]) throw new Error(`claimTouch: ${p.kind} touch already in the ledger for ask ${p.askId}`)
  const touch: SentTouch = {
    at: now.toISOString(),
    messageId: p.messageId,
    label: p.label,
    text: p.text,
    mode,
    status: 'claimed',
  }
  const entry: LedgerEntry = existing
    ? { ...existing, [p.kind]: touch }
    : { clientId: p.clientId, askId: p.askId, [p.kind]: touch }
  return { version: 1, asks: { ...ledger.asks, [p.askId]: entry } }
}

/** Records how a claimed touch went. Throws if the touch was never claimed. */
export function recordResult(
  ledger: Ledger,
  askId: string,
  kind: TouchKind,
  r: { status: 'sent' | 'shadow' | 'failed'; providerId?: string; error?: string },
): Ledger {
  const entry = ledger.asks[askId]
  const touch = entry?.[kind]
  if (!entry || !touch) throw new Error(`recordResult: no ${kind} touch claimed for ask ${askId}`)
  const updated: SentTouch = { ...touch, status: r.status }
  delete updated.providerId
  delete updated.error
  if (r.providerId !== undefined) updated.providerId = r.providerId
  if (r.error !== undefined) updated.error = r.error
  return { version: 1, asks: { ...ledger.asks, [askId]: { ...entry, [kind]: updated } } }
}

/** Drops entries whose latest touch is older than LEDGER_KEEP_MS (and entries with no touch at all). */
export function pruneLedger(ledger: Ledger, now: Date): Ledger {
  const cutoff = now.getTime() - LEDGER_KEEP_MS
  const asks: Record<string, LedgerEntry> = {}
  for (const [key, entry] of Object.entries(ledger.asks)) {
    const times = [entry.first?.at, entry.holding?.at]
      .filter((t): t is string => typeof t === 'string')
      .map((t) => Date.parse(t))
      .filter((t) => !Number.isNaN(t))
    if (times.length === 0) continue
    if (Math.max(...times) < cutoff) continue
    asks[key] = entry
  }
  return { version: 1, asks }
}

export function serialiseLedger(ledger: Ledger): string {
  return JSON.stringify({ version: 1, asks: ledger.asks })
}
