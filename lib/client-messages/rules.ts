// Rules for a WhatsApp message the team writes in the Teams chat and Shadow sends (specs/client-messages.md): the text
// that may go, whose words it is, and when. Pure: no I/O.
import { hasCredential, HIDDEN } from '@/lib/ai/redact'
import { isYmd, istDate } from '@/lib/followups/dates'
import { OFFICE_CLOSE_MIN, OFFICE_OPEN_MIN } from '@/lib/touches/templates'

export const MAX_TEXT_CHARS = 2000
export const MAX_TEXT_LINES = 60
export const MAX_DAYS_AHEAD = 30
export const ALLOWED_TIMES = 'Messages to clients go out Monday to Saturday, 9:30 am to 6:30 pm.'

/** An error whose message is written for the user, so it can be shown as it is. */
export class ClientMessageError extends Error {}

// ---------------------------------------------------------------- the text

/** Control characters, zero-width characters and direction marks: nobody could see them on the card. */
const INVISIBLE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g

/** The text as it is stored, shown and sent. Words, line breaks and WhatsApp marks (*bold*) stay as written. */
export function cleanMessageText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(INVISIBLE, '').trim()
}

const LONG_NUMBER = /\b\d{9,18}\b/g
const MOBILE = /^(?:91)?[6-9]\d{9}$/
const ACCOUNT_WORD = /\b(?:a\/?c|acct|account)\b/i
const CARD_NUMBER = /\b\d{4}[ -]\d{4}[ -]\d{4}(?:[ -]\d{1,7})?\b/

/** Why this text may not go to a client, or null. The refused value is never repeated. */
export function messageTextProblem(text: string): string | null {
  if (!text) return 'The message is empty.'
  if (text.length > MAX_TEXT_CHARS) return `The message is too long. Keep it under ${MAX_TEXT_CHARS.toLocaleString('en-IN')} characters.`
  if (text.split('\n').length > MAX_TEXT_LINES) return `The message has too many lines. Keep it to ${MAX_TEXT_LINES}.`
  const numbers = text.match(LONG_NUMBER) ?? []
  const longNumber = CARD_NUMBER.test(text) || numbers.some((n) => !MOBILE.test(n) || ACCOUNT_WORD.test(text))
  if (text.includes(HIDDEN) || hasCredential(text) || longNumber) {
    return 'The message has what looks like a password, OTP, or account or card number in it. Shadow does not send those.'
  }
  return null
}

// ---------------------------------------------------------------- whose words

/** The text with quote styles and spacing made equal, and where each kept character was in the original. */
function comparable(text: string): { s: string; at: number[] } {
  let s = ''
  const at: number[] = []
  for (let i = 0; i < text.length; i++) {
    const c = /\s/.test(text[i]) ? ' ' : /[‘’‛]/.test(text[i]) ? "'" : /[“”„]/.test(text[i]) ? '"' : text[i]
    if (c === ' ' && (s === '' || s.endsWith(' '))) continue
    s += c
    at.push(i)
  }
  return { s, at }
}

/**
 * The same words as the user typed them (spacing, line breaks and quote marks from their message), or null when the
 * text is not in any of their messages, so somebody else worded it.
 */
export function userWords(text: string, userMessages: string[]): string | null {
  const want = comparable(text).s.trimEnd()
  if (!want) return null
  for (const message of userMessages) {
    const { s, at } = comparable(message)
    const from = s.indexOf(want)
    if (from >= 0) return cleanMessageText(message.slice(at[from], at[from + want.length - 1] + 1))
  }
  return null
}

const QUOTED = /["“„]([^"“”„]+)["”]/g
const QUOTE_MIN_WORDS = 4

/** True when the user put a sentence in quotes and the text does not carry it word for word. */
export function changesQuotedWords(text: string, message: string): boolean {
  const have = comparable(text).s
  return [...message.matchAll(QUOTED)]
    .map((m) => comparable(m[1]).s.trimEnd())
    .some((q) => q.split(' ').length >= QUOTE_MIN_WORDS && !have.includes(q))
}

const LINK = /(?:https?:\/\/|www\.)[^\s]+/gi

/** True when the text has a link the user did not type (a client message could have planted it). */
export function addsLink(text: string, userMessages: string[]): boolean {
  return (text.match(LINK) ?? []).some((url) => !userMessages.some((m) => m.includes(url)))
}

// ---------------------------------------------------------------- the time

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/

function allowed(dateYmd: string, minutes: number): boolean {
  return new Date(`${dateYmd}T00:00:00Z`).getUTCDay() !== 0 && minutes >= OFFICE_OPEN_MIN && minutes <= OFFICE_CLOSE_MIN
}

/** `date` is the day it goes, in case the year was corrected. */
export type SendTime = { ok: true; at: string | null; date: string | null } | { ok: false; error: string }

/**
 * When the message goes: an instant (ISO) for an IST date and time, or null for "now" (no date and no time). Unlike a
 * document reminder it may go on a Saturday. In late December the AI writes "2 January" with the old year: when the same
 * day next year is within the days allowed, that is the day meant (the card shows it with the year).
 */
export function sendTime(date: string | null | undefined, time: string | null | undefined, now: Date): SendTime {
  let d = date?.trim() || null
  const t = time?.trim() || null
  if (!d && !t) {
    return sendableNow(now) ? { ok: true, at: null, date: null } : { ok: false, error: `${ALLOWED_TIMES} Ask the user for a day and time.` }
  }
  if (!d || !t) return { ok: false, error: 'Give both the day and the time, or neither to send it now.' }
  const hm = HM.exec(t)
  if (!isYmd(d) || !hm) return { ok: false, error: 'The day must be YYYY-MM-DD and the time HH:mm.' }
  const nextYear = `${Number(d.slice(0, 4)) + 1}${d.slice(4)}`
  if (d < istDate(now.toISOString()) && isYmd(nextYear) && daysUntil(nextYear, now) >= 0 && daysUntil(nextYear, now) <= MAX_DAYS_AHEAD) d = nextYear
  if (!allowed(d, Number(hm[1]) * 60 + Number(hm[2]))) return { ok: false, error: ALLOWED_TIMES }
  const at = new Date(`${d}T${t}:00+05:30`)
  if (at.getTime() <= now.getTime()) return { ok: false, error: 'That time has passed. Pick a time in the future.' }
  if (at.getTime() - now.getTime() > MAX_DAYS_AHEAD * 24 * 60 * 60_000) return { ok: false, error: `Pick a day within ${MAX_DAYS_AHEAD} days.` }
  return { ok: true, at: at.toISOString(), date: d }
}

function daysUntil(dateYmd: string, now: Date): number {
  return Math.round((Date.parse(dateYmd) - Date.parse(istDate(now.toISOString()))) / (24 * 60 * 60_000))
}

/** Monday to Saturday, 9:30 am to 6:30 pm IST. */
export function sendableNow(now: Date): boolean {
  const ist = new Date(now.getTime() + 330 * 60_000)
  return allowed(istDate(now.toISOString()), ist.getUTCHours() * 60 + ist.getUTCMinutes())
}
