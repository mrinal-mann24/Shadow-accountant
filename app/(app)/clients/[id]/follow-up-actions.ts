'use server'
// Follow-up buttons on the client page (Done / Not needed / Extend 1 day, Answered / Not a repeat, Remind client on).
// All writes go through lib/data (scoped by AppUser, read only in view as), which also keeps an open client reminder true.
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { z } from 'zod'
import { assertNotViewingAs, ForbiddenError, requireUser, ViewAsReadOnlyError } from '@/lib/auth/session'
import { followUpActionInReminder, moveReminderDate } from '@/lib/data'
import { teamReminderAt } from '@/lib/followups/dates'
import { showOnTeamsCards } from '@/lib/teams/approval-cards'
import { REMINDER_BLOCKS } from '@/lib/touches/reminder-check'
import type { FollowUpActionState } from '@/components/accountant/follow-ups'

const Input = z.object({
  id: z.uuid(),
  action: z.enum(['done', 'cancel', 'extend']),
})

// Messages from followUpAction that are safe and useful to show as they are. Anything else (database errors,
// "followUpAction: ..." wrappers) is logged and replaced by a generic line, never shown raw.
const KNOWN_ERRORS = new Set([
  'Follow-up not found.',
  'This follow-up is already closed.',
  'Only promises and document requests can be extended.',
  'Only document requests get client reminders.',
  // Why Shadow could not send the reminder (not in the reminder pilot, sensitive item, 2 already sent, switched off).
  ...REMINDER_BLOCKS,
])

function friendlyError(e: unknown): string | null {
  // ViewAsReadOnlyError extends ForbiddenError, so it is checked first.
  if (e instanceof ViewAsReadOnlyError) return 'Read only while viewing as another accountant.'
  // Out of scope client, or a role that cannot act (engineer).
  if (e instanceof ForbiddenError) return 'You cannot change this follow-up.'
  if (e instanceof Error && e.message === 'Unknown follow-up action.') return 'That change is not valid.'
  if (e instanceof Error && KNOWN_ERRORS.has(e.message)) return e.message
  return null
}

export async function followUpFormAction(_prev: FollowUpActionState, formData: FormData): Promise<FollowUpActionState> {
  const user = await requireUser()
  const parsed = Input.safeParse({ id: formData.get('id'), action: formData.get('action') })
  if (!parsed.success) return { ok: false, error: 'That change is not valid.' }

  try {
    assertNotViewingAs(user)
    const changed = await followUpActionInReminder(user, parsed.data.id, parsed.data.action)
    if (changed.length) after(() => showOnTeamsCards(changed))
  } catch (e) {
    const known = friendlyError(e)
    if (known) return { ok: false, error: known }
    console.error('followUpFormAction failed', e)
    return { ok: false, error: 'Could not update the follow-up. Please try again.' }
  }

  revalidatePath('/clients/[id]', 'page')
  revalidatePath('/home')
  return { ok: true, error: null }
}

const RemindInput = z.object({
  id: z.uuid(),
  date: z.string().trim().min(1).max(10),
  time: z.string().trim().min(1).max(5),
})

/** "Remind client on": the team picks the date and time Shadow reminds the client about a document request. */
export async function followUpRemindAction(_prev: FollowUpActionState, formData: FormData): Promise<FollowUpActionState> {
  const user = await requireUser()
  const parsed = RemindInput.safeParse({ id: formData.get('id'), date: formData.get('date'), time: formData.get('time') })
  if (!parsed.success) return { ok: false, error: 'Pick a reminder date and time.' }
  // Checked here too, so its message can be shown as it is.
  const when = teamReminderAt(parsed.data.date, parsed.data.time, new Date())
  if (!when.ok) return { ok: false, error: when.error }

  try {
    assertNotViewingAs(user)
    const changed = await moveReminderDate(user, parsed.data.id, parsed.data.date, parsed.data.time)
    if (changed.length) after(() => showOnTeamsCards(changed))
  } catch (e) {
    const known = friendlyError(e)
    if (known) return { ok: false, error: known }
    console.error('followUpRemindAction failed', e)
    return { ok: false, error: 'Could not set the reminder. Please try again.' }
  }

  revalidatePath('/clients/[id]', 'page')
  revalidatePath('/home')
  return { ok: true, error: null }
}
