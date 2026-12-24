// Used by the "first reply in business hours" metric (lib/metrics) and by the Teams card jobs (waiting time, and cards
// only in business hours). The SLA and health score use clock time, 24x7 (decided 17 Nov 2026: accountants work any time).
// Business-hours arithmetic. Business hours: Monday to Saturday, 10:00 to 19:00 in the given timezone.
// Public holidays are NOT handled (they count as business days).

export const BUSINESS_START_HOUR = 10
export const BUSINESS_END_HOUR = 19

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(timezone, f)
  }
  return f
}

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; second: number }

function localParts(ms: number, timezone: string): LocalParts {
  const parts: Record<string, number> = {}
  for (const p of formatter(timezone).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value)
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour === 24 ? 0 : parts.hour,
    minute: parts.minute,
    second: parts.second,
  }
}

/** Offset of the timezone from UTC at instant `ms`, in milliseconds (IST = +19 800 000). */
function offsetAt(ms: number, timezone: string): number {
  const p = localParts(ms, timezone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - Math.floor(ms / 1000) * 1000
}

/** UTC instant for a wall-clock time in the timezone. */
function zonedToUtc(year: number, month: number, day: number, hour: number, timezone: string): number {
  const guess = Date.UTC(year, month - 1, day, hour)
  const first = guess - offsetAt(guess, timezone)
  return guess - offsetAt(first, timezone)
}

/**
 * Minutes between a and b that fall inside business hours (Mon to Sat 10:00 to 19:00 local).
 * Returns 0 when b is not after a. Fractional minutes are kept.
 */
export function businessMinutesBetween(a: Date, b: Date, timezone: string): number {
  const start = a.getTime()
  const end = b.getTime()
  if (!(end > start)) return 0

  const first = localParts(start, timezone)
  // Walk local calendar days from a's local date to b's local date.
  let cursor = Date.UTC(first.year, first.month - 1, first.day)
  let total = 0
  for (let guard = 0; guard < 100_000; guard++) {
    const d = new Date(cursor)
    const y = d.getUTCFullYear()
    const m = d.getUTCMonth() + 1
    const day = d.getUTCDate()
    const winStart = zonedToUtc(y, m, day, BUSINESS_START_HOUR, timezone)
    if (winStart >= end) break
    if (d.getUTCDay() !== 0) {
      const winEnd = zonedToUtc(y, m, day, BUSINESS_END_HOUR, timezone)
      const overlap = Math.min(end, winEnd) - Math.max(start, winStart)
      if (overlap > 0) total += overlap
    }
    cursor += 86_400_000
  }
  return total / 60_000
}

/** Mon to Sat, 10:00 to 19:00 in the timezone: the only time Teams cards go out. */
export function inBusinessHours(now: Date, timezone: string): boolean {
  return businessMinutesBetween(now, new Date(now.getTime() + 1), timezone) > 0
}

const WINDOW_STEP_MS = 15 * 60_000

/**
 * The start of a "last `minutes`" window that also covers the closed time inside it: on Monday 10:05 the last 120 minutes
 * start on Saturday afternoon. In the middle of a business day it is simply `minutes` ago. Accurate to 15 minutes.
 */
export function businessWindowStart(now: Date, minutes: number, timezone: string): Date {
  let start = now.getTime() - minutes * 60_000
  while (businessMinutesBetween(new Date(start - WINDOW_STEP_MS), now, timezone) <= minutes) start -= WINDOW_STEP_MS
  return new Date(start)
}
