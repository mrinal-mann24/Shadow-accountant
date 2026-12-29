// Shared types for the touches layer (automatic WhatsApp replies to clients). Pure, client-safe.
// Spec: specs/touches-v1.md. Rules approved by the seniors and interns on 3 Dec 2026.

/** What a client message is. Only QUALIFYING_LABELS get a first touch. */
export type TouchLabel = 'query' | 'question' | 'compliance' | 'data' | 'otp' | 'ack' | 'other'
export const TOUCH_LABELS: readonly TouchLabel[] = ['query', 'question', 'compliance', 'data', 'otp', 'ack', 'other']
export const QUALIFYING_LABELS: readonly TouchLabel[] = ['query', 'question', 'compliance', 'data']
/** The client wants something from us. These win over 'data': "Thank you" must never be the reply to a question. */
export const ASK_LABELS: readonly TouchLabel[] = ['query', 'question', 'compliance']

/** first: the acknowledgement. holding: one human-sounding reply when the client adds more before our team replies. */
export type TouchKind = 'first' | 'holding'

/** off: nothing is sent. shadow: the would-be message goes to the senior's Teams chat. live: sent on WhatsApp. */
export type TouchMode = 'off' | 'shadow' | 'live'

/** One WhatsApp message in an enabled client's main group, as the touches job sees it. */
export type TouchMessage = {
  /** client_messages.message_id */
  id: string
  clientId: string
  /** ISO time: message_timestamp, else created_at. */
  at: string
  /** Raw text. Mask (lib/ai/redact) before showing it anywhere or sending it to a model. */
  body: string
  messageType: string | null
  /** client: from the client side. team: a human team reply. touch: our own automatic message coming back. */
  from: 'client' | 'team' | 'touch'
  /** Sent from a team number. Set by the store; lets confirmTouches turn a typed "Thank you" back into 'team'. */
  outgoing?: boolean
}

/** One automatic message recorded in the ledger. */
export type SentTouch = {
  /** When it was claimed (ISO). */
  at: string
  /** The client message it answers. */
  messageId: string
  label: TouchLabel
  text: string
  mode: TouchMode
  /** claimed: written before sending. sent: on WhatsApp. shadow: posted to Teams only. failed: send failed. */
  status: 'claimed' | 'sent' | 'shadow' | 'failed'
  /** Periskope unique_id when sent live. */
  providerId?: string
  error?: string
}

/**
 * An ask is the run of client messages since the last human team message in the group, identified by the id of its
 * first client message (askId). At most one first touch and one holding reply per ask.
 */
export type LedgerEntry = { clientId: string; askId: string; first?: SentTouch; holding?: SentTouch }

/** settings 'touches_sent'. Entries older than LEDGER_KEEP_MS are pruned on write. */
export type Ledger = { version: 1; asks: Record<string, LedgerEntry> }

/** A touch the planner wants sent this run. */
export type PlannedTouch = {
  kind: TouchKind
  clientId: string
  askId: string
  /** The client message it answers. */
  messageId: string
  label: TouchLabel
  text: string
}

/** No automatic reply until a client message has waited this long without a team reply (interns may be typing). */
export const WAIT_MS = 5 * 60_000
/**
 * A client message that comes this soon after a human team message gets no first touch: a person is already in the
 * conversation (4 Dec 2026, HealthyChef: payment receipt a minute after our invoice got "we will update the books").
 * 30 minutes since 10 Dec 2026 (was 15): Down The Rabbit Hole got "Will check and revert back shortly" for "Please
 * add me", 17 minutes after our team shared a call link, while the team was running that call.
 */
export const TEAM_ACTIVE_MS = 30 * 60_000
/**
 * A client message is labelled only during this window after the WAIT_MS wait (about 10 runs). Labelling once,
 * early, keeps model calls down and stops a late different label from sending a touch long after the message.
 */
export const LABEL_WINDOW_MS = 10 * 60_000
/** A client message older than this never gets an automatic reply (missed runs, history). */
export const MAX_AGE_MS = 2 * 60 * 60_000
/** Ledger entries are kept this long. */
export const LEDGER_KEEP_MS = 14 * 24 * 60 * 60_000
/** Most automatic messages sent in one run (all clients). */
export const MAX_SENDS_PER_RUN = 10

export const TOUCHES_ENABLED_KEY = 'touches_enabled'
export const TOUCHES_LEDGER_KEY = 'touches_sent'

/** settings 'touches_enabled': the main-group client ids that get touches, and from when (no backfill before it). */
export type TouchesEnabled = {
  clientIds: string[]
  enabledAt: string
  /** When client nudges start for the same groups (asks before it never get one). Missing or bad: nudges are off. */
  nudgesFrom?: string
  /** Limits client nudges to these of clientIds (nudgeClientIds). Missing: all of them. Touches ignore it. */
  nudgesClientIds?: string[]
}
