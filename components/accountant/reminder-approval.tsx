'use client'
// The client reminder that waits for a person's approval, on the client page: the same message and buttons as the Teams
// card (lib/teams/cards.ts approvalCard). Data and the server action come in as props; no server imports here.
// Spec: specs/followup-approval.md.
import { useActionState } from 'react'
import { Button } from '@/components/ui/button'
import type { OpenReminderApproval } from '@/lib/data/reminder-approvals'
import { cn } from '@/lib/utils'
import { actReadOnlyNote, type FollowUpActionState } from './follow-ups'
import { formatDateTime } from './logic'

type Action = (prev: FollowUpActionState, formData: FormData) => Promise<FollowUpActionState>
/** By follow-up id: the full text and when it was asked, so documents with the same name can be told apart. */
type Documents = Record<string, { item: string; askedAt: string }>
type User = { role: string; viewingAs: boolean }

/** Render it also without a reminder (null): an answer can end the reminder, and its message must still be seen. */
export function ReminderApproval({ approval, documents, action, user }: { approval: OpenReminderApproval | null; documents: Documents; action: Action; user: User }) {
  const [state, formAction, pending] = useActionState(action, { ok: true, error: null })
  const said = pending ? 'Saving...' : (state.error ?? state.note ?? '')
  return (
    <div className={cn(approval || said ? 'mb-5 flex flex-col gap-2' : 'sr-only')}>
      {approval && <Panel approval={approval} documents={documents} formAction={formAction} pending={pending} readOnlyNote={actReadOnlyNote(user)} />}
      <p role="status" className={cn('text-xs', !pending && state.error ? 'text-destructive' : 'text-muted-foreground')}>
        {said}
      </p>
    </div>
  )
}

function Panel({
  approval: a,
  documents,
  formAction,
  pending,
  readOnlyNote,
}: {
  approval: OpenReminderApproval
  documents: Documents
  formAction: (formData: FormData) => void
  pending: boolean
  readOnlyNote: string | null
}) {
  const waiting = a.status === 'waiting'
  const disabled = readOnlyNote !== null || pending
  return (
    <form action={formAction} className="flex flex-col gap-3 rounded-xl border border-primary/25 bg-primary-soft p-4 text-sm">
      <input type="hidden" name="id" value={a.id} />
      <input type="hidden" name="rev" value={a.rev} />
      <div>
        <h3 className="font-semibold">{waiting ? 'Send this reminder to the client?' : 'Reminder approved'}</h3>
        {a.trial && <p className="text-xs text-muted-foreground">Trial: nothing goes to the client.</p>}
      </div>
      <blockquote className="rounded-lg bg-background px-3 py-2 wrap-break-word">{a.text}</blockquote>
      <ul className="flex flex-col gap-1.5">
        {a.items.map((x) => {
          const doc = documents[x.followUpId]
          const name = doc?.item ?? x.name
          const asked = doc ? `asked ${formatDateTime(doc.askedAt)}` : null
          return (
            <li key={x.followUpId} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 wrap-break-word">
                {name} {asked && <span className="text-xs text-muted-foreground">({asked})</span>}
              </span>
              <Button
                type="submit"
                name="answer"
                value={x.followUpId}
                variant="outline"
                size="xs"
                disabled={disabled}
                aria-label={`Already received: ${name}${asked ? `, ${asked}` : ''}`}
              >
                Already received
              </Button>
            </li>
          )
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        {waiting && (
          <Button type="submit" name="answer" value="approve" size="sm" disabled={disabled}>
            Approve and send
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          {waiting
            ? 'Nothing is sent until someone approves. The question closes at 6:30 pm today.'
            : `Approved by ${a.approvedBy ?? 'the team'}. Shadow checks once more, then ${a.trial ? 'posts a trial note in Teams' : 'sends it'} in about 5 minutes.`}
        </p>
      </div>
      <p className="text-xs text-muted-foreground">
        Not needed, Extend 1 day or a new reminder date on one of these documents stops this reminder for today.
      </p>
      {readOnlyNote && <p className="text-xs text-muted-foreground">{readOnlyNote}</p>}
    </form>
  )
}
