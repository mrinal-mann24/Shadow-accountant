'use server'
// Approve and send / Already received on the client page, the same answers as the Teams card. They only record the answer
// (lib/data, scoped by the signed-in user); the nudges job checks again and sends. The Teams copies are updated after it.
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { z } from 'zod'
import { assertNotViewingAs, ForbiddenError, requireUser, ViewAsReadOnlyError } from '@/lib/auth/session'
import { approveReminder, markReminderReceived, type ApprovalAnswer } from '@/lib/data'
import { showOnTeamsCards } from '@/lib/teams/approval-cards'
import { APPROVAL_NOT_FOUND, APPROVAL_NOT_SAVED, APPROVAL_REFUSED, RECEIVED_NOT_DONE, TRIAL_OVER } from '@/lib/touches/nudge-approval'
import { REMINDER_BLOCKS } from '@/lib/touches/reminder-check'
import type { FollowUpActionState } from '@/components/accountant/follow-ups'

const Input = z.object({
  id: z.uuid(),
  rev: z.coerce.number().int().min(1),
  /** 'approve', or the follow-up id of the document that was already received. */
  answer: z.union([z.literal('approve'), z.uuid()]),
})

const SAFE_ERRORS = new Set<string>([APPROVAL_NOT_FOUND, APPROVAL_NOT_SAVED, TRIAL_OVER, ...REMINDER_BLOCKS])

export async function reminderApprovalAction(_prev: FollowUpActionState, formData: FormData): Promise<FollowUpActionState> {
  const user = await requireUser()
  const parsed = Input.safeParse({ id: formData.get('id'), rev: formData.get('rev'), answer: formData.get('answer') })
  if (!parsed.success) return { ok: false, error: 'That change is not valid.' }
  const { id, rev, answer } = parsed.data

  let r: ApprovalAnswer
  try {
    assertNotViewingAs(user)
    r = answer === 'approve' ? await approveReminder(user, id, rev) : await markReminderReceived(user, id, answer)
  } catch (e) {
    if (e instanceof ViewAsReadOnlyError) return { ok: false, error: 'Read only while viewing as another accountant.' }
    if (e instanceof ForbiddenError) return { ok: false, error: 'You cannot answer for this client.' }
    if (e instanceof Error && SAFE_ERRORS.has(e.message)) return { ok: false, error: e.message }
    console.error('reminderApprovalAction failed', e)
    return { ok: false, error: 'Could not save your answer. Please try again.' }
  }

  // Also after a refusal: the page then shows the reminder as it is now.
  revalidatePath('/clients/[id]', 'page')
  if (!r.ok) return { ok: false, error: APPROVAL_REFUSED[r.refusal] }
  const views = r.also ? [r.view, r.also] : [r.view]
  after(() => showOnTeamsCards(views))
  revalidatePath('/home')
  if (r.notDone) return { ok: false, error: RECEIVED_NOT_DONE }
  if (answer === 'approve') return { ok: true, error: null, note: 'Approved.' }
  const { status, items } = r.view.approval
  const tooLate = (status === 'sending' || status === 'sent') && items.some((x) => x.followUpId === answer)
  return { ok: true, error: null, note: tooLate ? 'Marked as received, but this reminder was already sent or is being sent.' : 'Marked as received.' }
}
