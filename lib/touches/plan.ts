// The touches decision engine: which automatic WhatsApp message (if any) one client should get this run.
// Pure and client-safe: no I/O, no clock (now is passed in). Spec: specs/touches-v1.md.
import { isShortTouchText, normaliseTouchText, touchText } from './templates'
import {
  ASK_LABELS,
  LABEL_WINDOW_MS,
  MAX_AGE_MS,
  QUALIFYING_LABELS,
  TEAM_ACTIVE_MS,
  WAIT_MS,
  type Ledger,
  type LedgerEntry,
  type PlannedTouch,
  type TouchKind,
  type TouchLabel,
  type TouchMessage,
} from './types'

export type Ask = { askId: string; clientMessages: TouchMessage[]; closed: boolean }
export type TouchSkip = { messageId: string; reason: string }
export type TouchPlan = { planned: PlannedTouch[]; skipped: TouchSkip[] }

function time(at: string): number {
  return Date.parse(at)
}

/** Oldest first, by time then id. Messages with a bad time sort first so they never look recent. */
function sortMessages(messages: TouchMessage[]): TouchMessage[] {
  return [...messages].sort((a, b) => {
    const ta = time(a.at)
    const tb = time(b.at)
    const na = Number.isNaN(ta) ? -Infinity : ta
    const nb = Number.isNaN(tb) ? -Infinity : tb
    if (na !== nb) return na < nb ? -1 : 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

/** How long before / after the ledger's claim time our own message may show up in client_messages. */
const OWN_BEFORE_MS = 2 * 60_000
const OWN_AFTER_MS = 30 * 60_000

/**
 * Our short texts ("Thank you", "Noted", "Will check and revert back shortly") are words the team types too. Such a
 * message is ours only when the ledger has a live touch with the same text for this client claimed just before it;
 * otherwise a person wrote it, so it is a team reply (or a client message). Without this, a team "Thank you" would not
 * close the ask and the client would get our "Thank you" on top. Pure.
 */
export function confirmTouches(messages: TouchMessage[], ledger: Ledger): TouchMessage[] {
  const ours = Object.values(ledger.asks).flatMap((e) =>
    [e.first, e.holding]
      .filter((s): s is NonNullable<typeof s> => !!s && s.mode === 'live' && (s.status === 'sent' || s.status === 'claimed'))
      .map((s) => ({ clientId: e.clientId, text: normaliseTouchText(s.text), at: time(s.at) })),
  )
  return messages.map((m) => {
    if (m.from !== 'touch' || !isShortTouchText(m.body)) return m
    const at = time(m.at)
    const text = normaliseTouchText(m.body)
    const backed = ours.some((o) => o.clientId === m.clientId && o.text === text && at >= o.at - OWN_BEFORE_MS && at <= o.at + OWN_AFTER_MS)
    return backed ? m : { ...m, from: m.outgoing === false ? 'client' : 'team' }
  })
}

/**
 * Splits one group's messages into asks. An ask is the run of client messages since the last human team message.
 * Our own automatic messages ('touch') do not end an ask. A team message after an ask closes it.
 */
export function buildAsks(messages: TouchMessage[]): Ask[] {
  const asks: Ask[] = []
  let current: Ask | null = null
  for (const m of sortMessages(messages)) {
    if (m.from === 'client') {
      if (!current || current.closed) {
        current = { askId: m.id, clientMessages: [], closed: false }
        asks.push(current)
      }
      current.clientMessages.push(m)
    } else if (m.from === 'team') {
      if (current) current.closed = true
    }
  }
  return asks
}

function isQualifying(label: TouchLabel): boolean {
  return QUALIFYING_LABELS.includes(label)
}

type PlanInput = {
  now: Date
  messages: TouchMessage[]
  labels: ReadonlyMap<string, TouchLabel>
  ledger: Ledger
  enabledAt: string
  /**
   * ISO start of the window the messages were read from. An open ask whose first message is older than this would
   * otherwise get a new askId (and a second first touch): the ledger entry is carried over instead. Default: 24 h
   * before now.
   */
  readFrom?: string
}

const DEFAULT_READ_MS = 24 * 60 * 60_000

function latestTouchAt(e: LedgerEntry): number {
  const ts = [e.first?.at, e.holding?.at].filter((x): x is string => !!x).map(time).filter((t) => !Number.isNaN(t))
  return ts.length ? Math.max(...ts) : -Infinity
}

/**
 * The ledger entry for the open ask. Normally keyed by its askId. When the ask began before the read window, its
 * first messages are not in `messages`, so buildAsks gives it a newer askId: then the client's newest entry with a
 * touch after both the last team message and the window start is the same ask.
 */
export function entryForOpenAsk(i: Omit<PlanInput, 'labels' | 'enabledAt'>, ask: Ask): LedgerEntry | undefined {
  const own = i.ledger.asks[ask.askId]
  if (own) return own
  const clientId = ask.clientMessages[0]?.clientId
  const teamTimes = i.messages.filter((m) => m.from === 'team').map((m) => time(m.at)).filter((t) => !Number.isNaN(t))
  const lastTeamAt = teamTimes.length ? Math.max(...teamTimes) : -Infinity
  const readFromMs = i.readFrom ? time(i.readFrom) : i.now.getTime() - DEFAULT_READ_MS
  const floor = Math.max(lastTeamAt, Number.isNaN(readFromMs) ? -Infinity : readFromMs)
  return Object.values(i.ledger.asks)
    .filter((e) => e.clientId === clientId && latestTouchAt(e) > floor)
    .sort((a, b) => latestTouchAt(b) - latestTouchAt(a))[0]
}

/**
 * Scans candidate client messages in order for the first qualifying one and checks its timing. Unlabelled and
 * non-qualifying messages are recorded as skipped and the scan goes on. Returns the touch to plan, if any.
 *
 * A file gives way to an ask sent after it (29 Dec 2026, Navekadashi: a photo and, a second later, a question about it
 * got "Thank you."): the scan goes on to the ask, which must have waited WAIT_MS itself. If a later message, or one
 * at most LABEL_WINDOW_MS before the file, has no label, it may be an ask, so nothing is sent for the file this run.
 * Older ones do not count: labels are not stored, so every old message is unlabelled again.
 */
function pickTarget(
  kind: TouchKind,
  askId: string,
  candidates: TouchMessage[],
  i: PlanInput,
  enabledAtMs: number,
  skipped: TouchSkip[],
): PlannedTouch | null {
  // Times of human team messages: a first touch is never sent for a client message that came soon after one.
  const teamTimes =
    kind === 'first' ? i.messages.filter((m) => m.from === 'team').map((m) => time(m.at)).filter((t) => !Number.isNaN(t)) : []
  let lastUnlabelledAt = -Infinity
  for (const [index, m] of candidates.entries()) {
    const at0 = time(m.at)
    if (teamTimes.some((t) => t <= at0 && at0 - t <= TEAM_ACTIVE_MS)) {
      skipped.push({ messageId: m.id, reason: 'team active' })
      continue
    }
    const label = i.labels.get(m.id)
    if (!label) {
      skipped.push({ messageId: m.id, reason: 'unlabelled' })
      if (!Number.isNaN(at0)) lastUnlabelledAt = at0
      continue
    }
    if (!isQualifying(label)) {
      skipped.push({ messageId: m.id, reason: 'not a qualifying type' })
      continue
    }
    if (label === 'data') {
      const later = candidates.slice(index + 1).map((c) => i.labels.get(c.id))
      if (later.some((l) => l && ASK_LABELS.includes(l))) {
        skipped.push({ messageId: m.id, reason: 'client also asked something' })
        continue
      }
      if (later.some((l) => !l)) {
        skipped.push({ messageId: m.id, reason: 'later message unlabelled' })
        return null
      }
      if (at0 - lastUnlabelledAt <= LABEL_WINDOW_MS) {
        skipped.push({ messageId: m.id, reason: 'earlier message unlabelled' })
        return null
      }
    }
    const at = time(m.at)
    if (Number.isNaN(at)) {
      skipped.push({ messageId: m.id, reason: 'bad time' })
      return null
    }
    if (Number.isNaN(enabledAtMs) || at < enabledAtMs) {
      skipped.push({ messageId: m.id, reason: 'before enabledAt' })
      return null
    }
    const age = i.now.getTime() - at
    if (age < WAIT_MS) {
      skipped.push({ messageId: m.id, reason: 'waiting 5 min' })
      return null
    }
    if (age > MAX_AGE_MS) {
      skipped.push({ messageId: m.id, reason: 'too old' })
      return null
    }
    return { kind, clientId: m.clientId, askId, messageId: m.id, label, text: touchText(kind, label, i.now, askId) }
  }
  return null
}

/**
 * Plans at most one automatic message for one client's main group. Only the latest ask can get a touch, and only
 * while no human team message has followed it. First touch: the first qualifying client message of the ask, once it
 * has waited WAIT_MS. Holding reply: once per ask, for the first qualifying client message after a first touch that
 * was sent (or posted in shadow mode). Skip reasons never include message text.
 */
export function planTouches(i: PlanInput): TouchPlan {
  const skipped: TouchSkip[] = []
  const asks = buildAsks(i.messages)
  if (asks.length === 0) return { planned: [], skipped }

  // Every ask before the latest one was followed by a team message, so it is closed.
  for (const ask of asks.slice(0, -1)) skipped.push({ messageId: ask.askId, reason: 'team replied' })

  const ask = asks[asks.length - 1]
  if (ask.closed) {
    skipped.push({ messageId: ask.askId, reason: 'team replied' })
    return { planned: [], skipped }
  }

  const enabledAtMs = time(i.enabledAt)
  const entry = entryForOpenAsk(i, ask)
  const first = entry?.first

  if (!entry || !first) {
    // Never a first touch for a message that already answered (or got) a touch in any ask.
    const touched = new Set(Object.values(i.ledger.asks).flatMap((e) => [e.first?.messageId, e.holding?.messageId]))
    const fresh = ask.clientMessages.filter((m) => {
      if (!touched.has(m.id)) return true
      skipped.push({ messageId: m.id, reason: 'already answered' })
      return false
    })
    const p = pickTarget('first', ask.askId, fresh, i, enabledAtMs, skipped)
    return { planned: p ? [p] : [], skipped }
  }

  if (entry.holding) {
    skipped.push({ messageId: entry.holding.messageId, reason: 'already sent' })
    return { planned: [], skipped }
  }
  if (first.status !== 'sent' && first.status !== 'shadow') {
    skipped.push({ messageId: first.messageId, reason: `first touch ${first.status}` })
    return { planned: [], skipped }
  }

  const firstAt = time(first.at)
  if (Number.isNaN(firstAt)) {
    skipped.push({ messageId: first.messageId, reason: 'bad time' })
    return { planned: [], skipped }
  }
  const after = ask.clientMessages.filter((m) => time(m.at) > firstAt)
  const p = pickTarget('holding', entry.askId, after, i, enabledAtMs, skipped)
  return { planned: p ? [p] : [], skipped }
}
