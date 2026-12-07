'use client'
// Scope section on the client page (Raghav, 7 Dec 2026: document the scope after every onboarding call and get the
// client's sign-off on email or WhatsApp). Paste meeting notes, write the scope, copy the message to send, then mark
// it shared and signed off. Data comes from the server page and the server actions are passed in as props, so the
// browser never queries Supabase. Shadow never sends anything to the client: the user copies and sends.
import { useActionState, useState } from 'react'
import { Check, Mail, MessageCircle, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  CALL_TYPES,
  CHANNEL_LABEL,
  emailScopeMessage,
  MAX_SCOPE_CHARS,
  SCOPE_TEMPLATE,
  scopeStatus,
  STATUS_LABEL,
  whatsappScopeMessage,
  type ScopeStatus,
  type ScopeVersion,
  type StoredScope,
} from '@/lib/client-scope/logic'
import { cn } from '@/lib/utils'
import { formatDate, formatDateTime } from './logic'
import { EmptyState } from './ui'

export type NotesActionState = { ok: boolean; error: string | null; meetingId: string | null; next: 'notes' | 'scope' }
export type ScopeActionState = { ok: boolean; error: string | null; op: 'save' | 'shared' | 'signed_off' | null }
export type MeetingOption = { id: string; label: string }

type Mode = 'view' | 'notes' | 'edit' | 'shared' | 'signoff'

const PILL: Record<ScopeStatus, string> = {
  none: 'bg-muted text-muted-foreground',
  draft: 'bg-muted text-foreground',
  shared: 'bg-warning-soft text-warning',
  signed_off: 'bg-success-soft text-success',
}

const field = 'h-9 rounded-lg border border-input bg-card px-2 text-sm'

export function ClientScopePanel({
  clientId,
  clientName,
  scope,
  meetings,
  today,
  senderName,
  canEdit,
  canAddNotes,
  notesAction,
  scopeAction,
}: {
  clientId: string
  clientName: string
  /** null when the saved scope could not be read. */
  scope: StoredScope | null
  meetings: MeetingOption[]
  /** YYYY-MM-DD in IST. */
  today: string
  /** Signs the copied message. */
  senderName: string | null
  canEdit: boolean
  canAddNotes: boolean
  notesAction: (prev: NotesActionState, fd: FormData) => Promise<NotesActionState>
  scopeAction: (prev: ScopeActionState, fd: FormData) => Promise<ScopeActionState>
}) {
  const [mode, setModeRaw] = useState<Mode>('view')
  // Messages from the last save show until the user opens another form, so an old error never sits under a new one.
  const [showResult, setShowResult] = useState<'notes' | 'scope' | null>(null)
  const setMode = (m: Mode) => {
    setModeRaw(m)
    setShowResult(null)
  }
  const [meetingId, setMeetingId] = useState('')
  const [copied, setCopied] = useState<'whatsapp' | 'email' | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)

  const [notesState, notesFormAction, notesPending] = useActionState(
    async (prev: NotesActionState, fd: FormData) => {
      const r = await notesAction(prev, fd)
      if (r.ok) {
        setMeetingId(r.meetingId ?? '')
        setModeRaw(r.next === 'scope' && canEdit ? 'edit' : 'view')
      }
      setShowResult('notes')
      return r
    },
    { ok: false, error: null, meetingId: null, next: 'notes' },
  )

  const [scopeState, scopeFormAction, scopePending] = useActionState(
    async (prev: ScopeActionState, fd: FormData) => {
      const r = await scopeAction(prev, fd)
      if (r.ok) setModeRaw('view')
      setShowResult('scope')
      return r
    },
    { ok: false, error: null, op: null },
  )

  if (!scope) return <EmptyState>The saved scope could not be read. Ask an engineer to check it.</EmptyState>

  const status = scopeStatus(scope)
  const current = scope.current
  const meetingLabel = (id: string | null) => (id ? (meetings.find((m) => m.id === id)?.label ?? 'a saved meeting') : null)

  async function copy(kind: 'whatsapp' | 'email') {
    if (!current) return
    let text: string
    if (kind === 'whatsapp') {
      text = whatsappScopeMessage(clientName, current.text, senderName)
    } else {
      const mail = emailScopeMessage(clientName, current.text, senderName)
      text = `Subject: ${mail.subject}\n\n${mail.body}`
    }
    try {
      await navigator.clipboard.writeText(text)
      setCopied(kind)
      setCopyError(null)
    } catch {
      setCopyError('Could not copy. Select the scope text and copy it yourself.')
    }
  }

  const hidden = (
    <>
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="expected" value={current?.version ?? 0} />
    </>
  )
  const cancel = (pending: boolean) => (
    <Button type="button" variant="ghost" onClick={() => setMode('view')} disabled={pending}>
      Cancel
    </Button>
  )

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', PILL[status])}>{STATUS_LABEL[status]}</span>
        {current && <span className="font-mono text-xs text-muted-foreground">Version {current.version}</span>}
      </div>

      {mode === 'view' && !current && (
        <p className="text-muted-foreground">
          After the onboarding call, paste the notes here and write down what we do and do not do. Then share it with the
          client and record their sign-off.
        </p>
      )}

      {mode === 'view' && current && (
        <>
          <ScopeText version={current} meeting={meetingLabel(current.sourceMeetingId)} />
          <Steps version={current} />
        </>
      )}

      {mode === 'notes' && (
        <form action={notesFormAction} className="flex flex-col gap-3 rounded-xl border border-line-soft p-3">
          <input type="hidden" name="clientId" value={clientId} />
          <p className="font-medium">Add meeting notes</p>
          <div className="flex flex-wrap gap-3">
            <label className="flex min-w-36 flex-1 flex-col gap-1">
              <span className="text-xs text-muted-foreground">Type of call</span>
              <select name="callType" defaultValue={CALL_TYPES[0]} className={field}>
                {CALL_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label className="flex w-40 flex-col gap-1">
              <span className="text-xs text-muted-foreground">Date of the call</span>
              <Input type="date" name="date" required defaultValue={today} max={today} className="h-9" />
            </label>
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Title (optional)</span>
            <Input name="title" maxLength={150} placeholder="e.g. Kick-off with the owner" className="h-9" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Notes or transcript</span>
            <Textarea name="notes" required rows={6} className="max-h-80" placeholder="Paste the meeting notes or the transcript here" />
          </label>
          <p className="text-xs text-muted-foreground">
            Saved as a meeting of this client, so it shows in Meetings and Shadow&apos;s chat can cite it. Passwords are
            hidden before saving. Transcripts longer than 40,000 characters are cut.
          </p>
          {showResult === 'notes' && notesState.error && (
            <p className="text-xs text-destructive" role="alert">
              {notesState.error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" name="next" value="notes" disabled={notesPending} className="press">
              {notesPending ? 'Saving…' : 'Save notes'}
            </Button>
            {canEdit && (
              <Button type="submit" name="next" value="scope" variant="outline" disabled={notesPending} className="press">
                Save and write scope
              </Button>
            )}
            {cancel(notesPending)}
          </div>
        </form>
      )}

      {mode === 'edit' && (
        <form action={scopeFormAction} className="flex flex-col gap-3 rounded-xl border border-line-soft p-3">
          {hidden}
          <input type="hidden" name="op" value="save" />
          <p className="font-medium">{current ? 'Edit scope' : 'Write scope'}</p>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Written from</span>
            <select name="meetingId" value={meetingId} onChange={(e) => setMeetingId(e.target.value)} className={field}>
              <option value="">No meeting</option>
              {meetings.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Scope</span>
            <Textarea name="text" required rows={9} maxLength={MAX_SCOPE_CHARS} defaultValue={current?.text ?? SCOPE_TEMPLATE} className="max-h-96" />
          </label>
          {current && current.sharedOn && (
            <p className="text-xs text-warning">Changing the text makes a new version. It has to be shared and signed off again.</p>
          )}
          {showResult === 'scope' && scopeState.error && scopeState.op === 'save' && (
            <p className="text-xs text-destructive" role="alert">
              {scopeState.error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={scopePending} className="press">
              {scopePending ? 'Saving…' : 'Save scope'}
            </Button>
            {cancel(scopePending)}
          </div>
        </form>
      )}

      {mode === 'shared' && current && (
        <form action={scopeFormAction} className="flex flex-col gap-3 rounded-xl border border-line-soft p-3">
          {hidden}
          <input type="hidden" name="op" value="shared" />
          <p className="font-medium">Mark as shared</p>
          <div className="flex flex-wrap gap-3">
            <label className="flex min-w-36 flex-1 flex-col gap-1">
              <span className="text-xs text-muted-foreground">Shared on</span>
              <select name="via" defaultValue="whatsapp" className={field}>
                <option value="whatsapp">WhatsApp</option>
                <option value="email">Email</option>
              </select>
            </label>
            <label className="flex w-40 flex-col gap-1">
              <span className="text-xs text-muted-foreground">Date</span>
              <Input type="date" name="on" required defaultValue={today} max={today} className="h-9" />
            </label>
          </div>
          {showResult === 'scope' && scopeState.error && scopeState.op === 'shared' && (
            <p className="text-xs text-destructive" role="alert">
              {scopeState.error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={scopePending} className="press">
              {scopePending ? 'Saving…' : 'Mark as shared'}
            </Button>
            {cancel(scopePending)}
          </div>
        </form>
      )}

      {mode === 'signoff' && current && (
        <form action={scopeFormAction} className="flex flex-col gap-3 rounded-xl border border-line-soft p-3">
          {hidden}
          <input type="hidden" name="op" value="signed_off" />
          <p className="font-medium">Mark signed off</p>
          <div className="flex flex-wrap gap-3">
            <label className="flex min-w-36 flex-1 flex-col gap-1">
              <span className="text-xs text-muted-foreground">Client agreed on</span>
              <select name="via" defaultValue={current.sharedVia ?? 'whatsapp'} className={field}>
                <option value="whatsapp">WhatsApp</option>
                <option value="email">Email</option>
                <option value="call">A call</option>
              </select>
            </label>
            <label className="flex w-40 flex-col gap-1">
              <span className="text-xs text-muted-foreground">Date</span>
              <Input type="date" name="on" required defaultValue={today} min={current.sharedOn ?? undefined} max={today} className="h-9" />
            </label>
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Their reply (optional, for the record)</span>
            <Input name="note" maxLength={500} placeholder='e.g. "Agreed, please go ahead"' className="h-9" />
          </label>
          {showResult === 'scope' && scopeState.error && scopeState.op === 'signed_off' && (
            <p className="text-xs text-destructive" role="alert">
              {scopeState.error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={scopePending} className="press">
              {scopePending ? 'Saving…' : 'Mark signed off'}
            </Button>
            {cancel(scopePending)}
          </div>
        </form>
      )}

      {mode === 'view' && (
        <div className="flex flex-col gap-3">
          {current && status !== 'signed_off' && (
            <div className="flex flex-col gap-2 border-t border-line-soft pt-3">
              <p className="text-xs text-muted-foreground">
                Send it to the client yourself. The message ends with: Please reply &quot;Agreed&quot; to confirm.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" className="press" onClick={() => copy('whatsapp')}>
                  {copied === 'whatsapp' ? <Check aria-hidden /> : <MessageCircle aria-hidden />}
                  {copied === 'whatsapp' ? 'Copied' : 'Copy WhatsApp message'}
                </Button>
                <Button type="button" variant="outline" size="sm" className="press" onClick={() => copy('email')}>
                  {copied === 'email' ? <Check aria-hidden /> : <Mail aria-hidden />}
                  {copied === 'email' ? 'Copied' : 'Copy email'}
                </Button>
              </div>
              {copyError && (
                <p className="text-xs text-destructive" role="alert">
                  {copyError}
                </p>
              )}
            </div>
          )}
          {showResult === 'scope' && scopeState.ok && scopeState.op && (
            <p className="text-xs text-success" role="status">
              {scopeState.op === 'save' ? 'Scope saved.' : scopeState.op === 'shared' ? 'Marked as shared.' : 'Marked signed off.'}
            </p>
          )}
          {showResult === 'notes' && notesState.ok && notesState.next === 'notes' && (
            <p className="text-xs text-success" role="status">
              Meeting notes saved.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {canEdit && current && status !== 'signed_off' && (
              <Button type="button" size="sm" className="press" onClick={() => setMode('signoff')}>
                Mark signed off
              </Button>
            )}
            {canEdit && current && status !== 'signed_off' && (
              <Button type="button" size="sm" variant="outline" className="press" onClick={() => setMode('shared')}>
                {status === 'shared' ? 'Shared again' : 'Mark as shared'}
              </Button>
            )}
            {canEdit && (
              <Button
                type="button"
                size="sm"
                variant={current ? 'outline' : 'default'}
                className="press"
                onClick={() => {
                  setMeetingId(current?.sourceMeetingId ?? meetings[0]?.id ?? '')
                  setMode('edit')
                }}
              >
                {current ? 'Edit scope' : 'Write scope'}
              </Button>
            )}
            {canAddNotes && (
              <Button type="button" size="sm" variant="outline" className="press" onClick={() => setMode('notes')}>
                <Plus aria-hidden />
                Add meeting notes
              </Button>
            )}
          </div>
          {!canEdit && (
            <p className="text-xs text-muted-foreground">
              {canAddNotes ? 'The client’s senior accountant writes and signs off the scope.' : 'Read only.'}
            </p>
          )}
        </div>
      )}

      {scope.history.length > 0 && mode === 'view' && (
        <details className="border-t border-line-soft pt-3">
          <summary className="cursor-pointer text-xs text-muted-foreground">Earlier versions ({scope.history.length})</summary>
          <ul className="mt-2 flex flex-col gap-3">
            {scope.history.map((v) => (
              <li key={v.version} className="rounded-lg bg-muted/50 p-2.5">
                <p className="mb-1 text-xs text-muted-foreground">
                  Version {v.version} · written by {v.writtenBy}
                  {v.writtenAt ? `, ${formatDateTime(v.writtenAt)}` : ''}
                  {v.signedOffOn ? ` · signed off ${formatDate(v.signedOffOn)}` : ''}
                </p>
                <p className="whitespace-pre-wrap wrap-break-word">{v.text}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function ScopeText({ version, meeting }: { version: ScopeVersion; meeting: string | null }) {
  const [all, setAll] = useState(false)
  const long = version.text.split('\n').length > 8 || version.text.length > 600
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs text-muted-foreground">
        {meeting ? `From ${meeting} · ` : ''}written by {version.writtenBy}
        {version.writtenAt ? `, ${formatDateTime(version.writtenAt)}` : ''}
      </p>
      <p className={cn('whitespace-pre-wrap wrap-break-word leading-6', !all && long && 'line-clamp-8')}>{version.text}</p>
      {long && (
        <button type="button" className="self-start text-xs text-primary hover:text-primary-hover" onClick={() => setAll((v) => !v)}>
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  )
}

function Steps({ version }: { version: ScopeVersion }) {
  const steps: { done: boolean; title: string; detail: string }[] = [
    { done: true, title: 'Scope written', detail: version.writtenAt ? formatDateTime(version.writtenAt) : '' },
    {
      done: !!version.sharedOn,
      title: version.sharedOn ? `Shared${version.sharedVia ? ` on ${CHANNEL_LABEL[version.sharedVia]}` : ''}` : 'Share with the client',
      detail: version.sharedOn ? `${formatDate(version.sharedOn)}${version.sharedBy ? `, by ${version.sharedBy}` : ''}` : 'Not shared yet',
    },
    {
      done: !!version.signedOffOn,
      title: version.signedOffOn ? `Signed off${version.signedOffVia ? ` on ${CHANNEL_LABEL[version.signedOffVia]}` : ''}` : 'Client sign-off',
      detail: version.signedOffOn
        ? `${formatDate(version.signedOffOn)}${version.signedOffBy ? `, recorded by ${version.signedOffBy}` : ''}${version.signedOffNote ? ` · “${version.signedOffNote}”` : ''}`
        : 'Waiting for "Agreed"',
    },
  ]
  return (
    <ol className="flex flex-col gap-2 border-t border-line-soft pt-3">
      {steps.map((s, i) => (
        <li key={i} className="flex items-start gap-2.5">
          <span
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px]',
              s.done ? 'bg-success-soft text-success' : 'bg-muted text-muted-foreground',
            )}
            aria-hidden
          >
            {s.done ? <Check className="size-3" /> : i + 1}
          </span>
          <div className="min-w-0">
            <p className={cn(!s.done && 'text-muted-foreground')}>
              {s.title}
              <span className="sr-only">{s.done ? ' (done)' : ' (to do)'}</span>
            </p>
            <p className="text-xs text-muted-foreground wrap-break-word">{s.detail}</p>
          </div>
        </li>
      ))}
    </ol>
  )
}
