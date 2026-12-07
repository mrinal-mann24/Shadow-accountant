// Client scope (Raghav, 7 Dec 2026: every onboarding call ends with a written scope, shared with the client on email
// or WhatsApp, and the client's sign-off kept in Shadow). Pure and browser-safe: types, the template, the share
// messages and the rules for changing a scope. The store (lib/data/client-scope.ts) keeps one settings row per client,
// key `client_scope:<client id>`, value = the JSON below. No new table.
//
// Rules:
// - Saving a different text makes a new version; the old one moves to history (newest first, at most MAX_HISTORY).
//   A new version starts as a draft: it has to be shared and signed off again.
// - Shared and signed off are recorded on the current version only. Sign-off without a share also counts as shared
//   (a scope agreed on a call).
// - Every change names the version it was made on; a different current version means someone else changed it first.

export const SCOPE_SETTING_PREFIX = 'client_scope:'
export const MAX_SCOPE_CHARS = 6000
export const MAX_NOTE_CHARS = 500
export const MAX_HISTORY = 20

export const SHARE_CHANNELS = ['whatsapp', 'email'] as const
export type ShareChannel = (typeof SHARE_CHANNELS)[number]
export const SIGN_OFF_CHANNELS = ['whatsapp', 'email', 'call'] as const
export type SignOffChannel = (typeof SIGN_OFF_CHANNELS)[number]

export const CHANNEL_LABEL: Record<SignOffChannel, string> = { whatsapp: 'WhatsApp', email: 'email', call: 'a call' }

export const CALL_TYPES = ['Onboarding call', 'Review call', 'Other call'] as const
export type CallType = (typeof CALL_TYPES)[number]

export const SCOPE_TEMPLATE = [
  'Included: ',
  'Not included: ',
  'Client sends: ',
  'We deliver: ',
  'Fees and billing: ',
  'Points of contact: ',
].join('\n')

export type ScopeVersion = {
  version: number
  text: string
  writtenBy: string
  writtenAt: string
  /** The meeting (va_meeting_transcripts.id) the scope was written from, if any. */
  sourceMeetingId: string | null
  sharedOn: string | null
  sharedVia: ShareChannel | null
  sharedBy: string | null
  signedOffOn: string | null
  signedOffVia: SignOffChannel | null
  signedOffBy: string | null
  /** The client's reply or a note, for the record. */
  signedOffNote: string | null
}

export type StoredScope = { current: ScopeVersion | null; history: ScopeVersion[] }

export type ScopeStatus = 'none' | 'draft' | 'shared' | 'signed_off'

export const STATUS_LABEL: Record<ScopeStatus, string> = {
  none: 'No scope yet',
  draft: 'Draft, not shared',
  shared: 'Shared, waiting for sign-off',
  signed_off: 'Signed off',
}

export const EMPTY_SCOPE: StoredScope = { current: null, history: [] }

export function scopeSettingKey(clientId: string): string {
  return `${SCOPE_SETTING_PREFIX}${clientId}`
}

export function scopeStatus(s: StoredScope | null | undefined): ScopeStatus {
  const c = s?.current
  if (!c) return 'none'
  if (c.signedOffOn) return 'signed_off'
  if (c.sharedOn) return 'shared'
  return 'draft'
}

// ---------------------------------------------------------------- Reading and writing the settings value

const YMD = /^\d{4}-\d{2}-\d{2}$/

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null
}

function ymd(v: unknown): string | null {
  return typeof v === 'string' && YMD.test(v) ? v : null
}

function oneOf<T extends string>(list: readonly T[], v: unknown): T | null {
  return typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : null
}

function parseVersion(raw: unknown): ScopeVersion | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const version = typeof r.version === 'number' && Number.isInteger(r.version) && r.version > 0 ? r.version : null
  const text = str(r.text)
  if (version === null || text === null) return null
  return {
    version,
    text,
    writtenBy: str(r.writtenBy) ?? 'Unknown',
    writtenAt: str(r.writtenAt) ?? '',
    sourceMeetingId: str(r.sourceMeetingId),
    sharedOn: ymd(r.sharedOn),
    sharedVia: oneOf(SHARE_CHANNELS, r.sharedVia),
    sharedBy: str(r.sharedBy),
    signedOffOn: ymd(r.signedOffOn),
    signedOffVia: oneOf(SIGN_OFF_CHANNELS, r.signedOffVia),
    signedOffBy: str(r.signedOffBy),
    signedOffNote: str(r.signedOffNote),
  }
}

/** The stored value, or EMPTY_SCOPE when missing. Throws on a value that is there but unreadable (never overwrite it). */
export function parseStoredScope(value: string | null | undefined): StoredScope {
  if (value === null || value === undefined || value.trim() === '') return EMPTY_SCOPE
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('The saved scope could not be read.')
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('The saved scope could not be read.')
  const p = parsed as { current?: unknown; history?: unknown }
  const current = p.current === null || p.current === undefined ? null : parseVersion(p.current)
  if (p.current && !current) throw new Error('The saved scope could not be read.')
  const history = Array.isArray(p.history) ? p.history.map(parseVersion).filter((v): v is ScopeVersion => v !== null) : []
  return { current, history }
}

export function serializeScope(s: StoredScope): string {
  return JSON.stringify({ current: s.current, history: s.history })
}

// ---------------------------------------------------------------- Changes

export class ScopeConflictError extends Error {
  constructor() {
    super('Someone else changed this scope just now. Reload the page and try again.')
    this.name = 'ScopeConflictError'
  }
}

export class ScopeInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScopeInputError'
  }
}

export type ScopeChange =
  | { kind: 'save'; text: string; sourceMeetingId: string | null }
  | { kind: 'shared'; on: string; via: ShareChannel }
  | { kind: 'signed_off'; on: string; via: SignOffChannel; note: string | null }

/** Line endings to \n, trailing spaces off, no more than one blank line in a row. */
export function cleanScopeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** YYYY-MM-DD in IST (India has no daylight saving). */
export function istYmd(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  return new Date(ms + 330 * 60_000).toISOString().slice(0, 10)
}

/**
 * Applies one change made on `expectedVersion` (0 when there was no scope). Returns the new stored value, or the same
 * object when nothing changed (the same text saved again). Throws ScopeConflictError or ScopeInputError.
 */
export function applyScopeChange(
  s: StoredScope,
  change: ScopeChange,
  expectedVersion: number,
  by: string,
  nowIso: string,
): StoredScope {
  const current = s.current
  if ((current?.version ?? 0) !== expectedVersion) throw new ScopeConflictError()

  if (change.kind === 'save') {
    const text = cleanScopeText(change.text)
    if (!text || text === cleanScopeText(SCOPE_TEMPLATE)) throw new ScopeInputError('Write the scope before saving.')
    if (text.length > MAX_SCOPE_CHARS) throw new ScopeInputError(`Keep the scope under ${MAX_SCOPE_CHARS} characters.`)
    if (current && current.text === text && current.sourceMeetingId === change.sourceMeetingId) return s
    const next: ScopeVersion = {
      version: (current?.version ?? 0) + 1,
      text,
      writtenBy: by,
      writtenAt: nowIso,
      sourceMeetingId: change.sourceMeetingId,
      sharedOn: null,
      sharedVia: null,
      sharedBy: null,
      signedOffOn: null,
      signedOffVia: null,
      signedOffBy: null,
      signedOffNote: null,
    }
    return { current: next, history: current ? [current, ...s.history].slice(0, MAX_HISTORY) : s.history }
  }

  if (!current) throw new ScopeInputError('Write the scope first.')
  if (current.signedOffOn) throw new ScopeInputError('This scope is already signed off. Edit it to start a new version.')
  if (!YMD.test(change.on)) throw new ScopeInputError('Pick a valid date.')
  if (change.on < istYmd(current.writtenAt)) throw new ScopeInputError('The date cannot be before the scope was written.')
  if (change.on > istYmd(nowIso)) throw new ScopeInputError('The date cannot be in the future.')

  if (change.kind === 'shared') {
    return { ...s, current: { ...current, sharedOn: change.on, sharedVia: change.via, sharedBy: by } }
  }

  if (current.sharedOn && change.on < current.sharedOn) throw new ScopeInputError('The sign-off date cannot be before it was shared.')
  const note = change.note?.trim() ? change.note.trim().slice(0, MAX_NOTE_CHARS) : null
  return {
    ...s,
    current: {
      ...current,
      sharedOn: current.sharedOn ?? change.on,
      sharedVia: current.sharedVia ?? (change.via === 'call' ? null : change.via),
      sharedBy: current.sharedBy ?? by,
      signedOffOn: change.on,
      signedOffVia: change.via,
      signedOffBy: by,
      signedOffNote: note,
    },
  }
}

// ---------------------------------------------------------------- Messages to send (copied, never sent by Shadow)

export const SIGN_OFF_ASK = 'Please reply "Agreed" to confirm, or tell us what to change.'

export function whatsappScopeMessage(clientName: string, text: string, from: string | null): string {
  return [
    `Hi ${clientName} team,`,
    '',
    'As discussed in our call, here is the scope of our Virtual Accounting service for you:',
    '',
    text,
    '',
    SIGN_OFF_ASK,
    '',
    'Thanks,',
    from?.trim() || 'Team AI Accountant',
  ].join('\n')
}

export function emailScopeMessage(clientName: string, text: string, from: string | null): { subject: string; body: string } {
  return {
    subject: `Scope of our Virtual Accounting service: ${clientName}`,
    body: [
      `Dear ${clientName} team,`,
      '',
      'Thank you for your time on the call. As discussed, here is the scope of our Virtual Accounting service for you:',
      '',
      text,
      '',
      SIGN_OFF_ASK,
      '',
      'Regards,',
      from?.trim() || 'Team AI Accountant',
    ].join('\n'),
  }
}

/** The meeting subject saved for pasted notes: "Onboarding call: Kick-off with the owner", or the type alone. */
export function meetingSubject(type: CallType, title: string): string {
  const t = title.replace(/\s+/g, ' ').trim()
  return t ? `${type}: ${t}` : type
}
