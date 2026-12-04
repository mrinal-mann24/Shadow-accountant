// The exact automatic messages, office hours, and the check that recognises our own automatic messages when they come
// back into client_messages through va-bot. Pure, client-safe.
// 4 Dec 2026: shortened to how the team writes ("Noted", "Thank you", "Will update you shortly", "Will check and revert
// back shortly"), because the longer wording read as AI generated. Each text pairs two phrases on purpose: a bare
// "Noted" or "Thank you" typed by the team would otherwise be taken for an automatic message (isAutoTouchText).
import { isNudgeText } from './nudge-text'
import type { TouchKind, TouchLabel } from './types'

/** Office-hours first touch, per message type. */
export const FIRST_TOUCH_OFFICE: Record<'query' | 'question' | 'compliance' | 'data', string> = {
  query: 'Noted. Will check and revert back shortly.',
  question: 'Noted. Will check and revert back shortly.',
  compliance: 'Noted. Will check and update you shortly.',
  data: 'Thank you. Will update you shortly.',
}

/** Outside office hours the first touch is the same for every type (team decision, 3 Dec 2026). */
export const FIRST_TOUCH_AFTER_HOURS = 'Noted. Will revert back on the next working day.'

/** Holding reply: sent once per ask when the client adds more after the first touch and before our team replies. */
export const HOLDING_OFFICE: readonly string[] = [
  'Noted, thank you.',
  'Noted. Will update you shortly.',
  'Thank you. Will check and revert back shortly.',
]
export const HOLDING_AFTER_HOURS: readonly string[] = [
  'Noted, thank you. Will revert back on the next working day.',
  'Thank you. Will check and revert back on the next working day.',
]

/**
 * Wording used before 4 Dec 2026. Never sent again, but still recognised: those messages are already in
 * client_messages and must keep counting as automatic, not as human team replies.
 */
const RETIRED_TEXTS: readonly string[] = [
  'Hi, thank you. We have received your request and are working on it. We will update you shortly.',
  'Hi, thank you for your question. We are checking this and will get back to you shortly.',
  'Hi, noted. We are checking this and will update you shortly.',
  'Thank you, we have received this. We will update it in the books and let you know if anything is missing.',
  'Hi, thank you. We have received your request. Our team will pick it up first thing on the next working day.',
  'Noted, thank you. We have added this to your request and will update you shortly.',
  'Got it, thank you. This is with our team and we will update you soon.',
  'Thanks for the update. We are on it and will get back to you shortly.',
  'Noted, thank you. We have added this to your request and our team will pick it up first thing on the next working day.',
  'Got it, thank you. Our team will look at this first thing on the next working day.',
]

/** Office hours agreed for the pilot: Monday to Friday, 09:30 to 18:30 IST. No holiday list yet. */
export const OFFICE_OPEN_MIN = 9 * 60 + 30
export const OFFICE_CLOSE_MIN = 18 * 60 + 30
const IST_OFFSET_MIN = 330

export function isOfficeHours(at: Date): boolean {
  const ist = new Date(at.getTime() + IST_OFFSET_MIN * 60_000)
  const day = ist.getUTCDay()
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes()
  return day >= 1 && day <= 5 && mins >= OFFICE_OPEN_MIN && mins < OFFICE_CLOSE_MIN
}

/** Stable small hash, so the same ask always gets the same holding wording. */
function pick<T>(list: readonly T[], key: string): T {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
  return list[h % list.length]
}

/** The text to send. `label` must be a qualifying label for a first touch. `now` decides office hours. */
export function touchText(kind: TouchKind, label: TouchLabel, now: Date, askId: string): string {
  const office = isOfficeHours(now)
  if (kind === 'holding') return pick(office ? HOLDING_OFFICE : HOLDING_AFTER_HOURS, askId)
  if (!office) return FIRST_TOUCH_AFTER_HOURS
  if (label === 'query' || label === 'question' || label === 'compliance' || label === 'data') return FIRST_TOUCH_OFFICE[label]
  throw new Error(`touchText: no first touch for label ${label}`)
}

function normalise(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.!\s]+$/u, '')
}

const ALL_TEXTS = new Set(
  [
    ...Object.values(FIRST_TOUCH_OFFICE),
    FIRST_TOUCH_AFTER_HOURS,
    ...HOLDING_OFFICE,
    ...HOLDING_AFTER_HOURS,
    ...RETIRED_TEXTS,
  ].map(normalise),
)

/**
 * True when a message is one of our automatic messages (exact template text, ignoring case, spacing and a trailing
 * full stop). Such a message is never a human team reply: it must not stop reminders, count as a first reply in
 * metrics, or end an ask. Known limit: a person who types the exact template text by hand is treated the same way.
 */
export function isAutoTouchText(body: string | null | undefined): boolean {
  if (!body) return false
  // Client nudges (lib/touches/nudge-text.ts) are automatic too: a fixed frame around the item wording.
  return ALL_TEXTS.has(normalise(body)) || isNudgeText(body)
}
