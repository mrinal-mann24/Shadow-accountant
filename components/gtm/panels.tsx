'use client'
// Shadow GTM overlays shared by every page: the status line, the lead drawer, the edit / add lead form and the
// follow-up draft. Rendered once in the GTM layout so any page can open them.
import { useEffect, useState } from 'react'
import { Check, Copy, Mail, Pencil, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { NOTE_DATE_MAX_DAYS_BACK, NOTE_KINDS, ONBOARDING_TARGET, PATH_DESC, STAGES, type NoteKind } from '@/lib/gtm/constants'
import { editDiff, expansionStars, formatEta, formFromLead, isOverdue, missingNext, todayIst, type LeadForm } from '@/lib/gtm/logic'
import type { DraftResult, Lead, LeadUpdates } from '@/lib/gtm/types'
import { cn } from '@/lib/utils'
import { LeadOpsSection } from './ops-link'
import { useGtm } from './provider'
import { fmtDate, Pill, Toasts, verdictTone } from './ui'

/** YYYY-MM-DD `days` before a YYYY-MM-DD day. */
const daysBefore = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)

const istTime = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`
}

/** Live or snapshot, onboarded brands against the December target, refresh and add lead. */
export function GtmStatusLine() {
  const { data, refresh, refreshing, canWrite, setAddOpen } = useGtm()
  const onboarded = data.leads.filter((l) => l.onboarded).length
  const pct = Math.min(100, Math.round((onboarded / ONBOARDING_TARGET) * 100))
  return (
    <div className="anim-rise mb-6 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl border bg-card px-4 py-3">
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <span className={cn('size-2 shrink-0 rounded-full', data.live ? 'bg-success' : 'bg-warning')} aria-hidden />
        {data.live ? (
          <span>
            <b className="font-semibold">Live</b> <span className="text-muted-foreground">from the CRM Google Sheet, read {istTime(data.snapshot)}. Edits save to the Sheet.</span>
          </span>
        ) : (
          <span>
            <b className="font-semibold">Read-only snapshot</b>{' '}
            <span className="text-muted-foreground">
              taken {istTime(data.snapshot)}.{data.liveError ? ` Live link failed: ${data.liveError}.` : ' Editing is off.'}
            </span>
          </span>
        )}
      </div>
      <div className="flex items-center gap-2.5" title="Onboarded = data access given, on pilot. Paid revenue follows after each pilot.">
        <span className="text-[13px] text-muted-foreground">Onboarded brands</span>
        <span className="font-mono text-sm font-medium tabular-nums">
          {onboarded} / {ONBOARDING_TARGET}
        </span>
        <span className="h-1.5 w-24 overflow-hidden rounded-full bg-secondary" aria-hidden>
          <span className="anim-grow block h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
        </span>
        <span className="text-xs text-muted-foreground">by Dec</span>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => refresh()} disabled={refreshing}>
          <RefreshCw className={cn(refreshing && 'animate-spin motion-reduce:animate-none')} aria-hidden />
          Refresh
        </Button>
        <Button size="sm" onClick={() => setAddOpen(true)} disabled={!canWrite} title={canWrite ? 'Add a lead to the Sheet' : 'Adding leads is not available on this read-only copy'}>
          <Plus aria-hidden />
          Add lead
        </Button>
      </div>
    </div>
  )
}

/** Everything that floats over the GTM pages. */
export function GtmOverlays() {
  return (
    <>
      <LeadDrawer />
      <LeadFormDialog />
      <DraftDialog />
      <Toasts />
    </>
  )
}

export function Stars({ lead }: { lead: Lead }) {
  const x = expansionStars(lead)
  if (!x) return null
  return (
    <span className="inline-flex items-center gap-1 text-[11px] whitespace-nowrap text-warning" title={`Expansion stars, COCO only: ${lead.expansionStars ?? 'unclear'}`}>
      {x.stars}
      {x.franchise && (
        <span className="rounded border border-warning px-1 text-[10px] leading-4" title={`Franchise: ${lead.franchise} (counts include franchise outlets; stars are COCO only)`}>
          FR
        </span>
      )}
    </span>
  )
}

function LeadDrawer() {
  const { drawerRow, openLead, lead, canWrite, openEdit, openDraft, today } = useGtm()
  const l = drawerRow == null ? undefined : lead(drawerRow)
  return (
    <Sheet open={!!l} onOpenChange={(o) => !o && openLead(null)}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-xl">
        {l && (
          <>
            <SheetHeader className="gap-3 border-b px-5 pt-5 pb-4">
              <div className="pr-8">
                <SheetTitle className="text-[20px] tracking-[-0.02em]">{l.brand}</SheetTitle>
                <SheetDescription className="mt-0.5">
                  Sheet row {l.row}
                  {l.owner ? ` · Owner ${l.owner}` : ' · Unassigned'}
                </SheetDescription>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Pill tone="blue">{l.status || 'No status'}</Pill>
                <Pill tone={verdictTone(l.verdict)}>
                  {l.verdict} · {l.score}/100{l.confidence ? ` · ${l.confidence} confidence` : ''}
                </Pill>
                <Pill title={l.bucketReason}>
                  {l.bucket} · Jev {Math.round(l.bucketConf * 100)}%
                </Pill>
                {l.onboarded && (
                  <Pill tone="green">
                    <Check className="size-3" aria-hidden /> Onboarded {l.onboarded}
                  </Pill>
                )}
                <Stars lead={l} />
              </div>
              <div className="flex gap-2">
                {canWrite && (
                  <Button size="sm" variant="outline" onClick={() => openEdit(l.row)}>
                    <Pencil aria-hidden /> Edit
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => openDraft(l.row)}>
                  <Mail aria-hidden /> Draft follow-up
                </Button>
              </div>
            </SheetHeader>
            <div className="px-5 py-4">
              <NextStepCard lead={l} today={today} />
              <LeadOpsSection lead={l} />
              {l.bucketReason && <p className="mt-3 text-[13px] text-muted-foreground">{l.bucketReason}</p>}
              {l.scoreCap && <p className="mt-1 text-[13px] text-warning">{l.scoreCap}</p>}
              <Tabs defaultValue="trail" className="mt-4">
                <TabsList>
                  <TabsTrigger value="trail">Discussion trail</TabsTrigger>
                  <TabsTrigger value="details">Details</TabsTrigger>
                </TabsList>
                <TabsContent value="trail" className="mt-3">
                  <Trail lead={l} />
                </TabsContent>
                <TabsContent value="details" className="mt-3">
                  <Details lead={l} />
                </TabsContent>
              </Tabs>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

function NextStepCard({ lead: l, today }: { lead: Lead; today: string }) {
  const od = isOverdue(l, today)
  const missing = missingNext(l)
  return (
    <div className={cn('rounded-xl border p-3', od || missing ? 'border-destructive/30 bg-destructive-soft/60' : 'bg-secondary/50')}>
      <div className="text-xs font-medium text-muted-foreground">Next step</div>
      <div className="mt-0.5 text-sm">{l.nextStep || 'None set'}</div>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className={cn(od && 'font-medium text-destructive')}>
          ETA {l.etaRaw || 'none'}
          {od ? ' · overdue' : ''}
        </span>
        <span>Pending with {l.pendingWith || 'nobody'}</span>
      </div>
      {missing && <div className="mt-1.5 text-xs font-medium text-destructive">Missing {missing}</div>}
      {l.pilotGap && <div className="mt-1 text-xs font-medium text-destructive">{l.pilotGap}</div>}
    </div>
  )
}

function Trail({ lead: l }: { lead: Lead }) {
  const dated = l.timeline.filter((e) => e.date).length
  if (!l.timeline.length) return <p className="text-sm text-muted-foreground">No history yet.</p>
  return (
    <div>
      <p className="mb-3 text-xs text-muted-foreground">{dated} dated entries, newest first</p>
      <ol className="relative flex flex-col gap-4 border-l pl-4">
        {l.timeline.map((e, i) => (
          <li key={`${e.date ?? 'u'}-${i}`} className="relative">
            <span className={cn('absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-card', e.date ? 'bg-primary' : 'bg-muted-foreground/40')} aria-hidden />
            <div className="text-[13px] font-semibold">{e.date ? fmtDate(e.date) : 'Undated'}</div>
            {(e.who.length > 0 || e.channels.length > 0) && (
              <div className="text-xs text-muted-foreground">{[e.who.join(', '), e.channels.join(', ')].filter(Boolean).join(' · ')}</div>
            )}
            <div className="mt-1.5 flex flex-col gap-1.5">
              {e.items.map((it, j) => (
                <div key={j} className="text-[13px] leading-relaxed">
                  {it.source && <span className="mr-1.5 rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground uppercase">{it.source}</span>}
                  {it.time && <b className="mr-1 font-medium">{it.time}</b>}
                  {it.text}
                </div>
              ))}
            </div>
            {e.next.length > 0 && <div className="mt-1.5 text-xs text-accent-foreground">Next: {e.next.join(' · ')}</div>}
          </li>
        ))}
      </ol>
    </div>
  )
}

function Details({ lead: l }: { lead: Lead }) {
  const rows: [string, React.ReactNode][] = [
    ['Owner', l.owner],
    ['Funnel', l.funnel || 'SMB'],
    ['Outlets', l.outlets],
    ['Blocker', l.blocker],
    ['Contact', l.contact],
    ['Profile', l.profile],
    ['Software / POS', l.software],
    ['Lead source', l.leadSource],
    [
      'Source URL',
      l.sourceUrl && /^https?:\/\//i.test(l.sourceUrl) ? (
        <a href={l.sourceUrl} target="_blank" rel="noopener noreferrer" className="break-all text-primary hover:underline">
          {l.sourceUrl}
        </a>
      ) : (
        l.sourceUrl
      ),
    ],
    ['Referrer', l.referrer],
    ['Referred by', l.referredBy],
    ['Counts for fee', l.countsForFee],
    ['Areas', l.areas.join(', ')],
    ['Likely path', l.likelyPath ? `${l.likelyPath} (${PATH_DESC[l.likelyPath] ?? ''})` : ''],
    ['Stuck reason', l.stuckReason],
    ['Park reason', l.parkReason],
    ['Referral payout', l.paidNote],
    ['First met', l.firstMet],
    ['Their problem', l.problem],
    ['Why they care', l.whyCare],
    ['What we offer', l.offer],
    ['Why it did not resonate', l.notResonate],
    ['Score breakdown', Object.entries(l.scoreParts).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(' · ')],
  ]
  return (
    <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-2.5 text-[13px]">
      {rows
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
    </dl>
  )
}

const EMPTY_FORM: LeadForm = { status: 'Yet to be connected', contact: '', software: '', nextStep: '', pendingWith: '', eta: '' }

function statusOptions(current?: string): string[] {
  const opts: string[] = [...STAGES]
  if (current && !opts.includes(current)) opts.unshift(current)
  return opts
}

/** Edit a lead (editRow) or add one (addOpen). Same six fields as Raghav's form. */
function LeadFormDialog() {
  const { editRow, openEdit, addOpen, setAddOpen, lead, save, createLead } = useGtm()
  const open = (editRow != null && !!lead(editRow)) || addOpen
  // Keep showing the same lead (or the add form) while the dialog fades out after closing.
  const [shownRow, setShownRow] = useState<number | null>(null)
  if (open && shownRow !== editRow) setShownRow(editRow)
  const l = shownRow == null ? undefined : lead(shownRow)
  const [form, setForm] = useState<LeadForm>(EMPTY_FORM)
  const [note, setNote] = useState('')
  // The day the note is about (blank: today) and what it was, so a call or meeting can be noted the next day.
  const [noteDate, setNoteDate] = useState('')
  const [noteKind, setNoteKind] = useState<NoteKind>('Update')
  const [firm, setFirm] = useState('')
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the form each time the dialog opens
    setForm(l ? formFromLead(l) : EMPTY_FORM)
    setNote('')
    setNoteDate('')
    setNoteKind('Update')
    setFirm('')
    setSource('')
    // Only when the dialog opens for a lead, not on every data change while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editRow])

  const close = () => {
    openEdit(null)
    setAddOpen(false)
  }
  const set = (k: keyof LeadForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      if (l) {
        const { updates, etaIso, log } = editDiff(l, form)
        const text = note.trim()
        close()
        // A dated note only when there is a note; field changes alone are logged today.
        await save({ lead: l, updates, etaIso, note: text && noteKind !== 'Update' ? `${noteKind}: ${text}` : text, log, noteDate: text ? noteDate : '' })
      } else {
        const name = firm.trim()
        if (!name) return
        const updates: LeadUpdates = { Status: form.status }
        if (form.contact.trim()) updates['Person we met'] = form.contact.trim()
        if (form.software.trim()) updates['Accounting software and POS'] = form.software.trim()
        if (form.nextStep.trim()) updates['Next step'] = form.nextStep.trim()
        if (form.pendingWith.trim()) updates['Pending with'] = form.pendingWith.trim()
        if (form.eta) updates.ETA = formatEta(form.eta)
        if (await createLead({ firm: name, updates, note: note.trim(), leadSource: source.trim() || undefined })) close()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{l ? `Edit ${l.brand}` : 'Add lead'}</DialogTitle>
            <DialogDescription>
              {l
                ? `Saves to Sheet row ${l.row}. The note goes into Latest update with its date (today unless you pick another) and your name.`
                : 'Adds a new row to the Sheet, or updates the row if the firm is already there. Owner defaults to Gagan.'}
            </DialogDescription>
          </DialogHeader>
          {!l && (
            <Field label="Firm" htmlFor="gf-firm">
              <Input id="gf-firm" required autoFocus value={firm} onChange={(e) => setFirm(e.target.value)} placeholder="Brand name" maxLength={200} />
            </Field>
          )}
          <Field label="Status" htmlFor="gf-status">
            <select
              id="gf-status"
              value={form.status}
              onChange={set('status')}
              className="h-9 w-full rounded-md border bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {statusOptions(l?.status).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Contact (person we met)" htmlFor="gf-contact">
              <Input id="gf-contact" value={form.contact} onChange={set('contact')} placeholder="Name, role, phone" maxLength={500} />
            </Field>
            <Field label="Software / POS" htmlFor="gf-software">
              <Input id="gf-software" value={form.software} onChange={set('software')} placeholder="e.g. Petpooja, Zoho" maxLength={300} />
            </Field>
          </div>
          <Field label="Next step" htmlFor="gf-next">
            <Textarea id="gf-next" rows={2} value={form.nextStep} onChange={set('nextStep')} maxLength={1000} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Pending with" htmlFor="gf-pending">
              <Input id="gf-pending" value={form.pendingWith} onChange={set('pendingWith')} maxLength={200} />
            </Field>
            <Field label="Follow-up date (ETA)" htmlFor="gf-eta">
              <Input id="gf-eta" type="date" value={form.eta} onChange={set('eta')} />
            </Field>
          </div>
          {!l && (
            <Field label="Lead source (optional)" htmlFor="gf-source">
              <Input id="gf-source" value={source} onChange={(e) => setSource(e.target.value)} placeholder="e.g. Gagan door-knock" maxLength={300} />
            </Field>
          )}
          {l && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Note type" htmlFor="gf-kind">
                <select
                  id="gf-kind"
                  value={noteKind}
                  onChange={(e) => setNoteKind(e.target.value as NoteKind)}
                  className="h-9 w-full rounded-md border bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {NOTE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Date of this note" htmlFor="gf-note-date">
                <Input
                  id="gf-note-date"
                  type="date"
                  value={noteDate || todayIst()}
                  min={daysBefore(todayIst(), NOTE_DATE_MAX_DAYS_BACK)}
                  max={todayIst()}
                  onChange={(e) => setNoteDate(e.target.value)}
                />
              </Field>
            </div>
          )}
          <Field label="Note (optional)" htmlFor="gf-note">
            <Textarea
              id="gf-note"
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={l ? 'What happened? For a call or meeting on an earlier day, pick its type and date above.' : 'What happened today?'}
              maxLength={4000}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {l ? 'Save' : 'Create lead'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor} className="text-[13px] text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  )
}

/** AI follow-up draft from the lead's full log. Drafts only: nothing is sent. Works once real data is connected. */
function DraftDialog() {
  const { draftRow, openDraft, lead, canWrite, save, toast } = useGtm()
  const l = draftRow == null ? undefined : lead(draftRow)
  const [situation, setSituation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<DraftResult | null>(null)
  const [logNote, setLogNote] = useState('')
  const [alsoNext, setAlsoNext] = useState(false)

  useEffect(() => {
    if (draftRow == null) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fresh draft each time the dialog opens
    setSituation('')
    setDraft(null)
    setError('')
    setLogNote('')
    setAlsoNext(false)
  }, [draftRow])

  async function run(e: React.FormEvent) {
    e.preventDefault()
    if (!l || !situation.trim()) return
    setBusy(true)
    setError('')
    setDraft(null)
    try {
      const res = await fetch('/api/gtm/draft', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ row: l.row, situation: situation.trim() }) })
      const json = (await res.json().catch(() => ({}))) as DraftResult & { error?: string }
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`)
      setDraft(json)
      setLogNote(json.logNote ?? '')
    } catch (err) {
      setError(`Draft failed: ${(err as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  async function saveNote() {
    if (!l || !logNote.trim()) return
    const updates: LeadUpdates = {}
    let etaIso: string | undefined
    if (alsoNext && draft?.nextStep && draft.nextStepDate && /^\d{4}-\d{2}-\d{2}$/.test(draft.nextStepDate)) {
      updates['Next step'] = draft.nextStep
      updates.ETA = formatEta(draft.nextStepDate)
      etaIso = draft.nextStepDate
    }
    openDraft(null)
    await save({ lead: l, updates, etaIso, note: logNote.trim(), log: '' })
  }

  const copy = (text?: string) =>
    navigator.clipboard.writeText(text ?? '').then(
      () => toast('Copied'),
      () => toast('Copy failed', 'error'),
    )

  return (
    <Dialog open={!!l} onOpenChange={(o) => !o && openDraft(null)}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        {l && (
          <div className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Draft follow-up · {l.brand}</DialogTitle>
              <DialogDescription>
                Stage {l.stage || l.status} · Next: {l.nextStep || 'none'}. Say what happened; the AI reads the full log. Drafts only, nothing is sent.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={run} className="flex flex-col gap-2">
              <Label htmlFor="gd-sit" className="sr-only">
                What happened
              </Label>
              <Textarea id="gd-sit" rows={3} required autoFocus value={situation} onChange={(e) => setSituation(e.target.value)} placeholder="e.g. RNR, he was supposed to call at 6 pm yesterday" maxLength={2000} />
              <div>
                <Button type="submit" disabled={busy || !situation.trim()}>
                  <Mail aria-hidden />
                  {busy ? 'Drafting...' : 'Draft WhatsApp and email'}
                </Button>
              </div>
            </form>
            {error && (
              <p role="alert" className="rounded-lg bg-destructive-soft px-3 py-2 text-sm text-destructive">
                {error}
              </p>
            )}
            {draft?.refused && <p className="rounded-lg bg-destructive-soft px-3 py-2 text-sm text-destructive">{draft.reason}</p>}
            {draft && !draft.refused && (
              <div className="flex flex-col gap-4 border-t pt-4">
                {draft.fallback && draft.note && <p className="text-[13px] text-warning">{draft.note}</p>}
                {draft.painsReferenced && (
                  <p className="text-[13px]">
                    <b className="font-medium">Pains referenced:</b> {draft.painsReferenced}
                  </p>
                )}
                <CopyBlock label="WhatsApp" value={draft.whatsapp} rows={5} onCopy={copy} />
                <CopyBlock label="Email subject" value={draft.email?.subject} rows={1} onCopy={copy} />
                <CopyBlock label="Email body" value={draft.email?.body} rows={8} onCopy={copy} />
                {draft.nextStep && (
                  <p className="text-[13px]">
                    <b className="font-medium">Suggested next step:</b> {draft.nextStep} by {draft.nextStepDate || 'no date'}
                  </p>
                )}
                {draft.logNote !== undefined && (
                  <div className="flex flex-col gap-2 rounded-xl bg-secondary/60 p-3">
                    <Label htmlFor="gd-log" className="text-[13px]">
                      Log note
                    </Label>
                    <Textarea id="gd-log" rows={2} value={logNote} onChange={(e) => setLogNote(e.target.value)} className="bg-card" maxLength={4000} />
                    {canWrite ? (
                      <>
                        {draft.nextStep && draft.nextStepDate && (
                          <label className="flex items-center gap-2 text-[13px]">
                            <input type="checkbox" checked={alsoNext} onChange={(e) => setAlsoNext(e.target.checked)} className="size-4 accent-[var(--primary)]" />
                            Also set next step to &ldquo;{draft.nextStep}&rdquo; with ETA {draft.nextStepDate}
                          </label>
                        )}
                        <div>
                          <Button size="sm" onClick={saveNote} disabled={!logNote.trim()}>
                            Save note to lead
                          </Button>
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-muted-foreground">Saving the note is not available on this read-only copy.</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function CopyBlock({ label, value, rows, onCopy }: { label: string; value?: string; rows: number; onCopy: (t?: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-medium">{label}</span>
        <Button type="button" size="xs" variant="ghost" onClick={() => onCopy(value)}>
          <Copy aria-hidden /> Copy
        </Button>
      </div>
      <Textarea readOnly rows={rows} value={value ?? ''} aria-label={label} className="text-[13px]" />
    </div>
  )
}
