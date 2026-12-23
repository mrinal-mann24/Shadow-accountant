// The line the evening check adds to a ticket's summary when it closes it. Pure, safe anywhere.
// It keeps the proof with the ticket, and it is how Shadow knows the ticket was closed automatically
// (lib/data/conversations.ts), because there is no council "close" verdict for these closes.
import { istTime } from '@/lib/council/prompt'
import type { Proof } from './types'

export const NOTE_START = "Closed by Shadow's evening check"

function head(closedAt: string): string {
  return `${NOTE_START}, ${istTime(closedAt)}.`
}

export function closeNote(closedAt: string, proof: Proof): string {
  const who = proof.direction === 'outgoing' ? 'our team' : 'client'
  return `${head(closedAt)} Proof (${who}, ${istTime(proof.at)}): "${proof.quote}"`
}

/** When the evening check last closed this ticket (to the end of that minute), read from its note. null when it never did. */
export function lastEveningClose(summary: string | null | undefined): string | null {
  const m = summary?.split(NOTE_START)[1]?.match(/^, (\d{1,2} \w+ \d{4}), (\d{1,2}:\d{2}) ([ap]m) IST\./i)
  const at = m ? Date.parse(`${m[1].replace(/\bSept\b/, 'Sep')} ${m[2]} ${m[3]} GMT+0530`) : NaN
  return Number.isNaN(at) ? null : new Date(at + 59_999).toISOString()
}

/** The summary with the note at the end. A note from an earlier close (ticket reopened since) is dropped. */
export function summaryWithNote(summary: string, note: string): string {
  const at = summary.indexOf(NOTE_START)
  const kept = (at >= 0 ? summary.slice(0, at) : summary).trim()
  return kept ? `${kept}\n\n${note}` : note
}

/** True when this very close was made by the evening check: the note carries the same closing minute. */
export function closedByEveningCheck(closedAt: string | null, summary: string | null | undefined): boolean {
  return !!closedAt && !!summary && summary.includes(head(closedAt))
}
