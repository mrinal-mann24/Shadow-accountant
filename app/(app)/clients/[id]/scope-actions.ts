'use server'
// Scope section on the client page: save pasted meeting notes as a meeting of the client, and write, share and sign
// off the client's scope. All writes go through lib/data (scoped by AppUser, read only while viewing as someone).
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { ForbiddenError, requireUser, ViewAsReadOnlyError } from '@/lib/auth/session'
import { CALL_TYPES, istYmd, meetingSubject, ScopeConflictError, ScopeInputError, SHARE_CHANNELS, SIGN_OFF_CHANNELS, type ScopeChange } from '@/lib/client-scope/logic'
import { isYmd } from '@/lib/followups/dates'
import { changeClientScope, saveClientTranscript } from '@/lib/data'
import type { NotesActionState, ScopeActionState } from '@/components/accountant/client-scope'

function friendlyError(e: unknown, what: string): string {
  // ViewAsReadOnlyError extends ForbiddenError, so it is checked first.
  if (e instanceof ViewAsReadOnlyError) return 'Read only while viewing as another accountant.'
  if (e instanceof ForbiddenError) return `You cannot change ${what} for this client.`
  if (e instanceof ScopeConflictError || e instanceof ScopeInputError) return e.message
  if (e instanceof Error && e.message === 'Nothing to save.') return 'Paste the notes before saving.'
  console.error(`scope action (${what}) failed`, e)
  return `Could not save ${what}. Please try again.`
}

const Notes = z.object({
  clientId: z.uuid(),
  callType: z.enum(CALL_TYPES),
  date: z.string().refine(isYmd),
  title: z.string().max(150),
  notes: z.string().max(200_000),
  next: z.enum(['notes', 'scope']),
})

export async function saveMeetingNotesAction(_prev: NotesActionState, formData: FormData): Promise<NotesActionState> {
  const user = await requireUser()
  const parsed = Notes.safeParse({
    clientId: formData.get('clientId'),
    callType: formData.get('callType'),
    date: formData.get('date'),
    title: formData.get('title') ?? '',
    notes: formData.get('notes') ?? '',
    next: formData.get('next') ?? 'notes',
  })
  if (!parsed.success) return { ok: false, error: 'Check the date and the notes.', meetingId: null, next: 'notes' }
  const { clientId, callType, date, title, notes, next } = parsed.data
  if (date > istYmd(new Date().toISOString())) return { ok: false, error: 'The call date cannot be in the future.', meetingId: null, next }
  if (!notes.trim()) return { ok: false, error: 'Paste the notes before saving.', meetingId: null, next }

  try {
    const { id } = await saveClientTranscript(user, { clientId, title: meetingSubject(callType, title), meetingDate: date, transcript: notes })
    revalidatePath('/clients/[id]', 'page')
    return { ok: true, error: null, meetingId: id, next }
  } catch (e) {
    return { ok: false, error: friendlyError(e, 'meeting notes'), meetingId: null, next }
  }
}

const Scope = z.discriminatedUnion('op', [
  z.object({ op: z.literal('save'), clientId: z.uuid(), expected: z.coerce.number().int().min(0), text: z.string().max(20_000), meetingId: z.union([z.uuid(), z.literal('')]) }),
  z.object({ op: z.literal('shared'), clientId: z.uuid(), expected: z.coerce.number().int().min(1), on: z.string(), via: z.enum(SHARE_CHANNELS) }),
  z.object({ op: z.literal('signed_off'), clientId: z.uuid(), expected: z.coerce.number().int().min(1), on: z.string(), via: z.enum(SIGN_OFF_CHANNELS), note: z.string().max(2000) }),
])

export async function scopeFormAction(_prev: ScopeActionState, formData: FormData): Promise<ScopeActionState> {
  const user = await requireUser()
  const get = (k: string) => formData.get(k) ?? undefined
  const parsed = Scope.safeParse({
    op: get('op'),
    clientId: get('clientId'),
    expected: get('expected'),
    text: get('text'),
    meetingId: get('meetingId') ?? '',
    on: get('on'),
    via: get('via'),
    note: get('note') ?? '',
  })
  if (!parsed.success) return { ok: false, error: 'That change is not valid.', op: null }
  const d = parsed.data
  const change: ScopeChange =
    d.op === 'save'
      ? { kind: 'save', text: d.text, sourceMeetingId: d.meetingId || null }
      : d.op === 'shared'
        ? { kind: 'shared', on: d.on, via: d.via }
        : { kind: 'signed_off', on: d.on, via: d.via, note: d.note || null }

  try {
    await changeClientScope(user, d.clientId, change, d.expected)
  } catch (e) {
    return { ok: false, error: friendlyError(e, 'the scope'), op: d.op }
  }
  revalidatePath('/clients/[id]', 'page')
  return { ok: true, error: null, op: d.op }
}
