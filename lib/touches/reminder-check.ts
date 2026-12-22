// Can Shadow actually send a client reminder for this document? Used before the team sets one (client page
// "Remind client on", Teams "Set reminder" card) and by Ask Shadow before it shows the card, so nobody is promised a
// WhatsApp reminder that the nudges job (nudge-job.ts / nudge-plan.ts) would never send. Pure: callers pass the
// settings they read. Every message here is safe to show the user as it is.
import { nudgeClientIds } from './ledger'
import { latestApproval } from './nudge-approval'
import { nudgesWithoutShadow } from './nudge-ledger'
import { attempts, isSensitiveItem, istDay, MAX_NUDGES_PER_ITEM, type NudgeLedger } from './nudge-plan'
import type { TouchesEnabled, TouchMode } from './types'

/** NUDGES_MODE, read at call time. Only 'shadow' and 'live' count; anything else (or unset) is 'off'. */
export function nudgesMode(value: string | undefined = process.env.NUDGES_MODE): TouchMode {
  const v = value?.trim().toLowerCase()
  return v === 'shadow' || v === 'live' ? v : 'off'
}

export const REMINDERS_OFF = 'Shadow is not sending client reminders right now. Please remind the client yourself.'
export const CLIENT_NOT_ON_REMINDERS =
  'Shadow does not send WhatsApp reminders to this client yet. Please remind the client yourself.'
export const SENSITIVE_NO_REMINDER =
  'Shadow never sends reminders about payments, fees, logins or identity documents. Please remind the client yourself.'
export const REMINDERS_USED_UP = `Shadow already sent ${MAX_NUDGES_PER_ITEM} reminders for this document, so it alerts the team instead of sending more. Please follow up with the client yourself.`

export const ASKED_TODAY = 'Shadow already asked about a reminder for this client today, and asks only once a day. Please pick another day.'

/** Every reason reminderBlock can give (shown to the user as it is). */
export const REMINDER_BLOCKS: readonly string[] = [REMINDERS_OFF, CLIENT_NOT_ON_REMINDERS, SENSITIVE_NO_REMINDER, REMINDERS_USED_UP, ASKED_TODAY]

/**
 * Why Shadow cannot remind the client about this document, or null when it can. Same rules as the nudges job:
 * reminders switched on (NUDGES_MODE), the client in the reminder pilot (settings touches_enabled, with nudgesFrom),
 * not a sensitive item, and fewer than MAX_NUDGES_PER_ITEM reminders already recorded for it.
 */
export function reminderBlock(i: {
  clientId: string
  followUpId: string
  item: string
  enabled: TouchesEnabled | null
  ledger: NudgeLedger
  mode: TouchMode
  /** Now, when the reminder is wanted today: the job asks about a client once a day. */
  today?: Date
}): string | null {
  if (i.mode === 'off') return REMINDERS_OFF
  if (!i.enabled?.nudgesFrom || !nudgeClientIds(i.enabled).includes(i.clientId)) return CLIENT_NOT_ON_REMINDERS
  if (isSensitiveItem(i.item)) return SENSITIVE_NO_REMINDER
  // Count as the job does: live mode ignores what was only posted to Teams during the trial.
  const ledger = i.mode === 'live' ? nudgesWithoutShadow(i.ledger) : i.ledger
  if (attempts(ledger, i.followUpId).length >= MAX_NUDGES_PER_ITEM) return REMINDERS_USED_UP
  const last = i.today && latestApproval(ledger, i.clientId, i.mode)
  if (i.today && last && istDay(Date.parse(last.approval.askedAt)) === istDay(i.today.getTime())) return ASKED_TODAY
  return null
}
