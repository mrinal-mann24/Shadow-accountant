'use server'
// WhatsApp group on the client page (Admin and Engineer, never while viewing as someone). The write goes through
// lib/data setWhatsappGroup, which refuses an id another client has and a client that already has a group.
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { ForbiddenError, requireUser, ViewAsReadOnlyError } from '@/lib/auth/session'
import { setWhatsappGroup } from '@/lib/data'
import { LinkInputError } from '@/lib/gtm/ops-link'
import type { GroupActionState } from '@/components/accountant/whatsapp-group-form'

const Body = z.object({ clientId: z.uuid(), groupId: z.string().max(60), groupName: z.string().max(120) })

export async function setWhatsappGroupAction(_prev: GroupActionState, formData: FormData): Promise<GroupActionState> {
  const user = await requireUser()
  const parsed = Body.safeParse({ clientId: formData.get('clientId'), groupId: formData.get('groupId') ?? '', groupName: formData.get('groupName') ?? '' })
  if (!parsed.success) return { ok: false, error: 'Check the group id and name.' }
  try {
    await setWhatsappGroup(user, parsed.data.clientId, { groupId: parsed.data.groupId, groupName: parsed.data.groupName })
    revalidatePath('/clients/[id]', 'page')
    return { ok: true, error: null }
  } catch (e) {
    // ViewAsReadOnlyError extends ForbiddenError, so it is checked first.
    if (e instanceof ViewAsReadOnlyError) return { ok: false, error: 'Read only while viewing as another accountant.' }
    if (e instanceof ForbiddenError) return { ok: false, error: 'Only Admins and Engineers can add the WhatsApp group.' }
    if (e instanceof LinkInputError) return { ok: false, error: e.message }
    console.error('whatsapp group action failed', e)
    return { ok: false, error: 'Could not save the group. Please try again.' }
  }
}
