'use client'
// "Report an issue" in the top bar (specs/shadow-issues-v1.md, screen 1). Checks the form here for quick feedback;
// reportIssueAction checks it again on the server and takes the reporter from the session.
import { useEffect, useRef, useState, useTransition } from 'react'
import { usePathname } from 'next/navigation'
import { CheckCircle2, MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { reportIssueAction } from '@/app/(app)/issues/actions'
import { issueInputMessage } from '@/lib/issues/messages'
import {
  DESCRIPTION_MAX,
  ISSUE_AREA_LABELS,
  ISSUE_AREAS,
  ISSUE_SEVERITIES,
  ISSUE_SEVERITY_LABELS,
  ISSUE_TYPE_LABELS,
  ISSUE_TYPES,
  newIssueInputSchema,
  TITLE_MAX,
  type IssueArea,
  type IssueSeverity,
  type IssueType,
} from '@/lib/issues/types'
import { cn } from '@/lib/utils'

type Draft = { type: IssueType; title: string; description: string; area: IssueArea; severity: IssueSeverity | 'unsure' }
const EMPTY: Draft = { type: 'bug', title: '', description: '', area: 'web', severity: 'unsure' }

const PLACEHOLDERS: Record<IssueType, string> = {
  bug: 'What did you do, what did you expect, and what happened instead?',
  feature: 'What would help, and how would you use it?',
  question: 'What would you like to know?',
}

/** Native radios styled as a segmented control, so arrow keys and screen readers work as usual. */
function Choice<T extends string>({
  name,
  legend,
  value,
  options,
  onChange,
}: {
  name: string
  legend: string
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-0.5 rounded-lg bg-secondary p-0.5">
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              'inline-flex h-8 flex-1 cursor-pointer items-center justify-center rounded-md px-3 text-[13px] whitespace-nowrap text-muted-foreground transition-colors duration-200',
              'hover:text-foreground has-checked:bg-card has-checked:font-medium has-checked:text-foreground has-checked:shadow-xs',
              'has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
            )}
          >
            <input type="radio" name={name} value={o.value} checked={o.value === value} onChange={() => onChange(o.value)} className="sr-only" />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export function ReportIssueSheet() {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [error, setError] = useState<{ message: string; onTitle: boolean } | null>(null)
  const [sentKey, setSentKey] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const titleRef = useRef<HTMLInputElement>(null)
  const doneRef = useRef<HTMLButtonElement>(null)
  const focusTitleNext = useRef(false)

  // The view swaps between the form and the success note, which unmounts the focused button: move focus on purpose.
  useEffect(() => {
    if (sentKey) doneRef.current?.focus()
    else if (focusTitleNext.current) {
      focusTitleNext.current = false
      titleRef.current?.focus()
    }
  }, [sentKey])

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }))
    setError(null)
  }

  function onOpenChange(next: boolean) {
    if (pending) return
    setOpen(next)
    if (next) return
    // A closed form keeps its draft (an accidental click loses nothing) but not an old error; a sent one starts fresh.
    setError(null)
    setSentKey(null)
  }

  function reportAnother() {
    focusTitleNext.current = true
    setSentKey(null)
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const input = {
      type: draft.type,
      title: draft.title,
      description: draft.description,
      area: draft.area,
      severity: draft.type === 'bug' && draft.severity !== 'unsure' ? draft.severity : null,
    }
    const check = newIssueInputSchema.safeParse(input)
    if (!check.success) {
      const onTitle = check.error.issues[0]?.path[0] === 'title'
      setError({ message: issueInputMessage(check.error), onTitle })
      if (onTitle) titleRef.current?.focus()
      return
    }
    setError(null)
    startTransition(async () => {
      try {
        const res = await reportIssueAction(input, pathname)
        if (res.ok) {
          setSentKey(res.key)
          setDraft(EMPTY)
        } else setError({ message: res.error, onTitle: false })
      } catch {
        // The server may have saved it before the connection dropped, so do not invite a blind retry.
        setError({ message: 'No reply from Shadow, so it may or may not have been sent. Your draft is kept.', onTitle: false })
      }
    })
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="sm" className="press" aria-label="Report an issue">
          <MessageSquarePlus aria-hidden />
          <span className="hidden sm:inline">Report an issue</span>
        </Button>
      </SheetTrigger>
      <SheetContent
        className="w-full gap-0 overflow-y-auto p-0 sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          titleRef.current?.focus()
        }}
      >
        {/* Always mounted, so screen readers announce the change when it is sent. */}
        <p role="status" className="sr-only">
          {sentKey ? `Sent as ${sentKey}` : ''}
        </p>
        <SheetHeader className="border-b px-5 pt-5 pb-4">
          <SheetTitle className="text-[20px] tracking-[-0.02em]">Report an issue</SheetTitle>
          <SheetDescription>A bug, an idea or a question about Shadow. It goes straight to the Engineer.</SheetDescription>
        </SheetHeader>

        {sentKey ? (
          <div className="flex flex-1 flex-col gap-5 px-5 py-6">
            <div className="anim-rise flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
              <div>
                <p className="font-medium">
                  Sent as <span className="font-mono">{sentKey}</span>
                </p>
                <p className="mt-1 text-sm text-muted-foreground">The Engineer has it. Thank you for reporting it.</p>
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={reportAnother}>
                Report another
              </Button>
              <SheetClose asChild>
                <Button ref={doneRef}>Done</Button>
              </SheetClose>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="flex flex-1 flex-col" noValidate>
            <div className="flex flex-col gap-5 px-5 py-5">
              <Choice
                name="issue-type"
                legend="What is it?"
                value={draft.type}
                options={ISSUE_TYPES.map((t) => ({ value: t, label: ISSUE_TYPE_LABELS[t] }))}
                onChange={(v) => set('type', v)}
              />

              <div className="flex flex-col gap-2">
                <div className="flex items-baseline justify-between">
                  <Label htmlFor="issue-title">Title</Label>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {draft.title.length}/{TITLE_MAX}
                  </span>
                </div>
                <Input
                  ref={titleRef}
                  id="issue-title"
                  value={draft.title}
                  maxLength={TITLE_MAX}
                  onChange={(e) => set('title', e.target.value)}
                  aria-invalid={error?.onTitle || undefined}
                  aria-describedby={error?.onTitle ? 'issue-error' : undefined}
                  placeholder={draft.type === 'bug' ? 'For example: Tickets page shows no tickets' : 'One line that sums it up'}
                />
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="issue-description">Details</Label>
                <Textarea
                  id="issue-description"
                  value={draft.description}
                  maxLength={DESCRIPTION_MAX}
                  rows={6}
                  onChange={(e) => set('description', e.target.value)}
                  placeholder={PLACEHOLDERS[draft.type]}
                  aria-describedby="issue-description-hint"
                />
                <p id="issue-description-hint" className="text-xs text-muted-foreground">
                  Optional. Do not paste passwords or client login details.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="issue-area">Where</Label>
                <Select value={draft.area} onValueChange={(v) => set('area', v as IssueArea)}>
                  <SelectTrigger id="issue-area" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ISSUE_AREAS.map((a) => (
                      <SelectItem key={a} value={a}>
                        {ISSUE_AREA_LABELS[a]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {draft.type === 'bug' && (
                <Choice
                  name="issue-severity"
                  legend="How serious is it?"
                  value={draft.severity}
                  options={[
                    ...ISSUE_SEVERITIES.map((s) => ({ value: s as Draft['severity'], label: ISSUE_SEVERITY_LABELS[s] })),
                    { value: 'unsure' as const, label: 'Not sure' },
                  ]}
                  onChange={(v) => set('severity', v)}
                />
              )}

              <p className="text-xs text-muted-foreground">
                Page: <span className="font-mono">{pathname}</span>
              </p>

              {error && (
                <p id="issue-error" role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {error.message}
                </p>
              )}
            </div>

            <SheetFooter className="mt-auto flex-row items-center justify-end gap-2 border-t px-5 py-4">
              <SheetClose asChild>
                <Button type="button" variant="ghost" disabled={pending}>
                  Cancel
                </Button>
              </SheetClose>
              <Button type="submit" disabled={pending} className="press">
                {pending ? 'Sending...' : 'Send'}
              </Button>
            </SheetFooter>
          </form>
        )}
      </SheetContent>
    </Sheet>
  )
}
