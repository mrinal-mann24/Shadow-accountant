'use client'
// The issue page's two forms: the Engineer's edit panel and the comment box. The server actions check access again;
// these only decide what to send. When the page re-renders with a newer issue (after a save, or someone else's
// change), the edit panel takes the fresh values but keeps its "Saved." line.
import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { commentIssueAction, updateIssueAction } from '@/app/(app)/issues/actions'
import {
  COMMENT_MAX,
  ISSUE_PRIORITIES,
  ISSUE_PRIORITY_LABELS,
  ISSUE_STATUS_LABELS,
  ISSUE_STATUSES,
  parseIssueKey,
  type IssuePriority,
  type IssueStatus,
} from '@/lib/issues/types'

const SELECT = 'h-9 w-full rounded-lg border border-input bg-card px-2 text-sm disabled:opacity-50'
const NONE = ''
const OFFLINE = 'No reply from Shadow. Check your connection and reload the page to see if it saved.'

type Feedback = { kind: 'saved' } | { kind: 'error'; message: string } | null

function FeedbackLine({ feedback, id }: { feedback: Feedback; id: string }) {
  return (
    <p id={id} aria-live="polite" className="min-h-5 text-sm">
      {feedback?.kind === 'saved' && <span className="text-success">Saved.</span>}
      {feedback?.kind === 'error' && (
        <span role="alert" className="text-destructive">
          {feedback.message}
        </span>
      )}
    </p>
  )
}

export function IssueEditPanel({
  number,
  status,
  priority,
  assigneeEmail,
  duplicateOf,
  updatedAt,
  assignees,
}: {
  number: number
  status: IssueStatus
  priority: IssuePriority | null
  assigneeEmail: string | null
  duplicateOf: number | null
  updatedAt: string
  assignees: { email: string; name: string }[]
}) {
  const [s, setS] = useState(status)
  const [p, setP] = useState<string>(priority ?? NONE)
  const [a, setA] = useState<string>(assigneeEmail ?? NONE)
  const [dup, setDup] = useState(duplicateOf ? String(duplicateOf) : '')
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [pending, startTransition] = useTransition()

  // A newer issue from the server replaces the form's values, so a stale value is never sent back as a change.
  const [seen, setSeen] = useState(updatedAt)
  if (seen !== updatedAt) {
    setSeen(updatedAt)
    setS(status)
    setP(priority ?? NONE)
    setA(assigneeEmail ?? NONE)
    setDup(duplicateOf ? String(duplicateOf) : '')
  }

  // An assignee who is no longer an Engineer still shows, so the select never hides the saved value.
  const options = assigneeEmail && !assignees.some((x) => x.email === assigneeEmail) ? [...assignees, { email: assigneeEmail, name: assigneeEmail }] : assignees

  const dupNumber = s === 'duplicate' ? parseIssueKey(dup) : null
  const patch: Record<string, unknown> = {}
  if (s !== status) patch.status = s
  if ((p || null) !== priority) patch.priority = p || null
  if ((a || null) !== assigneeEmail) patch.assigneeEmail = a || null
  if (s === 'duplicate' && dupNumber !== duplicateOf) patch.duplicateOf = dupNumber
  const dirty = Object.keys(patch).length > 0

  function save(e: React.FormEvent) {
    e.preventDefault()
    if (s === 'duplicate' && dupNumber === null) {
      setFeedback({ kind: 'error', message: 'Enter the issue this one duplicates, for example SHD-3.' })
      return
    }
    setFeedback(null)
    startTransition(async () => {
      try {
        const res = await updateIssueAction(number, patch)
        setFeedback(res.ok ? { kind: 'saved' } : { kind: 'error', message: res.error })
      } catch {
        setFeedback({ kind: 'error', message: OFFLINE })
      }
    })
  }

  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v)
    setFeedback(null)
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3.5" aria-describedby="edit-feedback">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="edit-status">Status</Label>
        <select id="edit-status" className={SELECT} value={s} disabled={pending} onChange={(e) => change(setS)(e.target.value as IssueStatus)}>
          {ISSUE_STATUSES.map((x) => (
            <option key={x} value={x}>
              {ISSUE_STATUS_LABELS[x]}
            </option>
          ))}
        </select>
      </div>
      {s === 'duplicate' && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="edit-dup">Duplicate of</Label>
          <input
            id="edit-dup"
            className={SELECT}
            value={dup}
            disabled={pending}
            placeholder="SHD-3"
            onChange={(e) => change(setDup)(e.target.value)}
          />
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="edit-priority">Priority</Label>
        <select id="edit-priority" className={SELECT} value={p} disabled={pending} onChange={(e) => change(setP)(e.target.value)}>
          <option value={NONE}>None</option>
          {ISSUE_PRIORITIES.map((x) => (
            <option key={x} value={x}>
              {ISSUE_PRIORITY_LABELS[x]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="edit-assignee">Assignee</Label>
        <select id="edit-assignee" className={SELECT} value={a} disabled={pending} onChange={(e) => change(setA)(e.target.value)}>
          <option value={NONE}>Nobody</option>
          {options.map((x) => (
            <option key={x.email} value={x.email}>
              {x.name}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit" disabled={!dirty || pending} className="press">
        {pending ? 'Saving...' : 'Save'}
      </Button>
      <FeedbackLine feedback={feedback} id="edit-feedback" />
    </form>
  )
}

export function IssueCommentBox({ number, primary, placeholder }: { number: number; primary: boolean; placeholder: string }) {
  const [text, setText] = useState('')
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [pending, startTransition] = useTransition()

  function send(e: React.FormEvent) {
    e.preventDefault()
    if (!text.trim()) {
      setFeedback({ kind: 'error', message: 'Write a comment first.' })
      return
    }
    setFeedback(null)
    startTransition(async () => {
      try {
        const res = await commentIssueAction(number, text)
        if (res.ok) {
          setText('')
          setFeedback({ kind: 'saved' })
        } else setFeedback({ kind: 'error', message: res.error })
      } catch {
        setFeedback({ kind: 'error', message: OFFLINE })
      }
    })
  }

  return (
    <form onSubmit={send} className="flex flex-col gap-2">
      <Label htmlFor="issue-comment" className="sr-only">
        Comment
      </Label>
      <Textarea
        id="issue-comment"
        value={text}
        rows={3}
        maxLength={COMMENT_MAX}
        disabled={pending}
        placeholder={placeholder}
        aria-describedby="comment-feedback"
        onChange={(e) => {
          setText(e.target.value)
          setFeedback(null)
        }}
      />
      <div className="flex items-start justify-between gap-3">
        <FeedbackLine feedback={feedback} id="comment-feedback" />
        <Button type="submit" variant={primary ? 'default' : 'outline'} disabled={pending} className="press shrink-0">
          {pending ? 'Adding...' : 'Add comment'}
        </Button>
      </div>
    </form>
  )
}
