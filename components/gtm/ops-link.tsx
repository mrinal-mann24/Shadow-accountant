'use client'
// Shadow GTM to Shadow Ops (spec: specs/gtm-ops-link.md): the "Ready for Shadow Ops" strip, the Set up in Ops dialog,
// the Link to a lead dialog, the Ops section in the lead drawer and the "In Ops" pill on Kanban cards. Everything reads
// and writes through /api/gtm/ops (Admin and Engineer only); the browser never talks to Supabase.
import Link from 'next/link'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Building2, Link2, RefreshCw, Search, Unlink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  clientsOfLead,
  nameScore,
  newInOps,
  pilotsToSetUp,
  readyForOps,
  suggestClients,
  suggestLeads,
  type OpsClient,
  type OpsLinkData,
} from '@/lib/gtm/ops-link'
import type { Lead } from '@/lib/gtm/types'
import { useGtm } from './provider'
import { fmtDate, NativeSelect, Pill } from './ui'

type SheetResult = { sheet?: 'written' | 'failed' | 'skipped'; sheetError?: string; linked?: boolean }

type OpsState = {
  data: OpsLinkData | null
  error: string | null
  busy: boolean
  setUpFor: string | null
  openSetUp: (brand: string | null) => void
  linkLeadFor: string | null
  openLinkLead: (clientId: string | null) => void
  client: (id: string) => OpsClient | undefined
  link: (clientId: string, lead: string) => Promise<boolean>
  create: (a: { lead: string; name: string; vaId: string; city: string }) => Promise<boolean>
  unlink: (clientId: string) => Promise<void>
  notGtm: (clientId: string) => Promise<void>
  retrySheet: (clientId: string) => Promise<void>
}

const Ctx = createContext<OpsState | null>(null)

function useOps(): OpsState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useOps must be used inside OpsLinkProvider')
  return v
}

async function call<T>(body?: unknown): Promise<T> {
  const res = await fetch(
    '/api/gtm/ops',
    body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
  )
  const json = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`)
  return json
}

const showDate = (iso: string | null): string => (iso ? fmtDate(iso.slice(0, 10)) : '')

export function OpsLinkProvider({ children }: { children: React.ReactNode }) {
  const { toast, refresh } = useGtm()
  const [data, setData] = useState<OpsLinkData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [setUpFor, openSetUp] = useState<string | null>(null)
  const [linkLeadFor, openLinkLead] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      setData(await call<OpsLinkData>())
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load the Ops links once after the GTM page mounts
    void reload()
  }, [reload])

  const clientMap = useMemo(() => new Map((data?.clients ?? []).map((c) => [c.id, c])), [data])
  const client = useCallback((id: string) => clientMap.get(id), [clientMap])

  /** Runs one change, then reads the links again (and the Sheet, whose Latest update may have a new line). */
  const run = useCallback(
    async (body: unknown, done: (r: SheetResult) => string): Promise<boolean> => {
      setBusy(true)
      try {
        const r = await call<SheetResult>(body)
        const msg = done(r)
        if (r.sheet === 'failed') toast(`${msg ? `${msg} ` : ''}Not yet noted in the Sheet: ${r.sheetError ?? 'use Retry on the lead'}.`, 'error')
        else if (msg) toast(msg)
        await reload()
        if (r.sheet === 'written') void refresh(true)
        return true
      } catch (e) {
        toast((e as Error).message, 'error')
        await reload()
        return false
      } finally {
        setBusy(false)
      }
    },
    [reload, refresh, toast],
  )

  const value: OpsState = {
    data,
    error,
    busy,
    setUpFor,
    openSetUp,
    linkLeadFor,
    openLinkLead,
    client,
    link: (clientId, lead) => run({ action: 'link', clientId, lead }, () => `Linked ${clientMap.get(clientId)?.name ?? 'the client'} to ${lead}.`),
    create: (a) =>
      run({ action: 'create', lead: a.lead, name: a.name, vaId: a.vaId, city: a.city.trim() || null }, (r) =>
        r.linked === false ? `Created ${a.name} in Shadow Ops, but the link was not saved. Link it from New in Ops.` : `Created ${a.name} in Shadow Ops.`,
      ),
    unlink: async (clientId) => void (await run({ action: 'unlink', clientId }, () => 'Unlinked. The Ops client is unchanged.')),
    notGtm: async (clientId) => void (await run({ action: 'not_gtm', clientId }, () => 'Marked as not a GTM lead.')),
    retrySheet: async (clientId) =>
      void (await run({ action: 'retry_sheet', clientId }, (r) => (r.sheet === 'written' ? 'Noted in the Sheet.' : r.sheet === 'skipped' ? 'This client is no longer linked.' : ''))),
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** Dialogs, rendered once in the GTM layout. */
export function OpsLinkOverlays() {
  return (
    <>
      <SetUpDialog />
      <LinkLeadDialog />
    </>
  )
}

// ---------------------------------------------------------------- Strip on the Kanban

export function OpsReadyStrip() {
  const { data: crm, canWrite, openLead } = useGtm()
  const { data, openSetUp, openLinkLead, notGtm, busy } = useOps()
  if (!data) return null
  const pilots = pilotsToSetUp(crm.leads, data.store)
  const fresh = newInOps(data.clients, data.store)
  if (!pilots.length && !fresh.length) return null
  const free = data.clients.filter((c) => !data.store.links[c.id])
  return (
    <section aria-labelledby="ops-ready" className="anim-rise mt-4 rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="ops-ready" className="text-[15px] font-semibold">
          Ready for Shadow Ops
        </h2>
        <p className="text-[13px] text-muted-foreground">Pilot and Paid leads not in Shadow Ops yet, and Ops clients added by hand with no lead.</p>
      </div>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        {pilots.length > 0 && (
          <div>
            <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Pilot or Paid, not in Shadow Ops ({pilots.length})</h3>
            <ul className="divide-y rounded-xl border">
              {pilots.map((l) => {
                const match = suggestClients(l.brand, free, 1)[0]
                return (
                  <li key={l.row} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <button type="button" onClick={() => openLead(l.row)} className="min-w-0 flex-1 text-left">
                      <span className="block truncate text-[13.5px] font-medium hover:underline">{l.brand}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {l.status}
                        {l.onboarded ? ` · onboarded ${l.onboarded}` : ''}
                        {match ? ` · looks like ${match.name} in Ops` : ''}
                      </span>
                    </button>
                    {canWrite && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => openSetUp(l.brand)}>
                        Set up in Ops
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
        {fresh.length > 0 && (
          <div>
            <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">New in Ops, no lead ({fresh.length})</h3>
            <ul className="divide-y rounded-xl border">
              {fresh.map((c) => {
                const match = suggestLeads(c.name, crm.leads, 1)[0]
                return (
                  <li key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <Link href={`/clients/${c.id}`} className="block truncate text-[13.5px] font-medium hover:underline">
                        {c.name}
                      </Link>
                      <span className="block truncate text-xs text-muted-foreground">
                        Added {showDate(c.createdAt)}
                        {c.vaName ? ` · ${c.vaName}` : ''}
                        {match ? ` · looks like ${match.brand}` : ''}
                      </span>
                    </div>
                    {canWrite && (
                      <div className="flex gap-1.5">
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => openLinkLead(c.id)}>
                          Link to a lead
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void notGtm(c.id)}>
                          Not a GTM lead
                        </Button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- Kanban card and drawer

export function OpsCardPill({ brand }: { brand: string }) {
  const ctx = useContext(Ctx)
  if (!ctx?.data || !clientsOfLead(brand, ctx.data.store).length) return null
  return (
    <div className="mt-1.5">
      <Pill tone="teal" title="Set up in Shadow Ops">
        <Building2 className="size-3" aria-hidden /> In Ops
      </Pill>
    </div>
  )
}

export function LeadOpsSection({ lead }: { lead: Lead }) {
  const { canWrite } = useGtm()
  const { data, error, client, openSetUp, unlink, retrySheet, busy } = useOps()
  if (!data) {
    return error ? <p className="mt-3 text-[13px] text-muted-foreground">Shadow Ops: {error}</p> : null
  }
  const ids = clientsOfLead(lead.brand, data.store)
  if (!ids.length) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-dashed p-3">
        <Building2 className="size-4 text-muted-foreground" aria-hidden />
        <span className="flex-1 text-[13px]">Not in Shadow Ops yet.</span>
        {canWrite && (
          <Button size="sm" variant={readyForOps(lead) ? 'default' : 'outline'} disabled={busy} onClick={() => openSetUp(lead.brand)}>
            Set up in Ops
          </Button>
        )}
      </div>
    )
  }
  return (
    <div className="mt-3 flex flex-col gap-2">
      {ids.map((id) => {
        const c = client(id)
        const link = data.store.links[id]
        return (
          <div key={id} className="rounded-xl border bg-secondary/40 p-3">
            <div className="flex items-start gap-2">
              <Building2 className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">
                  {c ? (
                    <Link href={`/clients/${id}`} className="inline-flex items-center gap-1 hover:underline">
                      {c.name} <ArrowUpRight className="size-3.5" aria-hidden />
                    </Link>
                  ) : (
                    'Client no longer in Shadow Ops'
                  )}
                </div>
                {c && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    In Shadow Ops since {showDate(c.onboardingDate ?? c.createdAt) || showDate(link.at)}
                    {c.vaName ? ` · ${c.vaName}` : ' · No accountant'}
                    {c.status && c.status.toLowerCase() !== 'active' ? ` · ${c.status}` : ''}
                  </p>
                )}
                {c && (
                  <p className="mt-1 text-xs">
                    {!c.hasGroup ? (
                      <span className="text-warning">No WhatsApp group yet. Add it on the client page.</span>
                    ) : c.serviceScore !== null ? (
                      <span className="font-mono tabular-nums">
                        Service {c.serviceScore} · Mood {c.moodScore ?? '-'}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">No health score yet.</span>
                    )}
                  </p>
                )}
                {!link.loggedAt && (
                  <p className="mt-1 flex items-center gap-2 text-xs text-warning">
                    Not yet noted in the Sheet.
                    {canWrite && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void retrySheet(id)}
                        className="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline"
                      >
                        <RefreshCw className="size-3" aria-hidden /> Retry
                      </button>
                    )}
                  </p>
                )}
              </div>
              {canWrite && (
                <Button size="sm" variant="ghost" disabled={busy} title="Remove the link. The Ops client is not changed." onClick={() => void unlink(id)}>
                  <Unlink aria-hidden /> Unlink
                </Button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ---------------------------------------------------------------- Dialogs

function ChoiceRow({ title, meta, onClick, disabled }: { title: string; meta: string; onClick: () => void; disabled: boolean }) {
  return (
    <li className="flex items-center gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px] font-medium">{title}</div>
        {meta && <div className="truncate text-xs text-muted-foreground">{meta}</div>}
      </div>
      <Button size="sm" variant="outline" disabled={disabled} onClick={onClick}>
        <Link2 aria-hidden /> Link this
      </Button>
    </li>
  )
}

function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} className="h-8 pl-8 text-[13px]" />
    </div>
  )
}

const clientMeta = (c: OpsClient) =>
  [c.vaName, c.status && c.status.toLowerCase() !== 'active' ? c.status : '', c.hasGroup ? '' : 'no WhatsApp group'].filter(Boolean).join(' · ')

function SetUpDialog() {
  const { data, setUpFor, openSetUp, link, create, busy } = useOps()
  const [q, setQ] = useState('')
  const [name, setName] = useState('')
  const [vaId, setVaId] = useState('')
  const [city, setCity] = useState('')
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the form each time the dialog opens for a lead
    setQ('')
    setName(setUpFor ?? '')
    setVaId('')
    setCity('')
    setErr(null)
  }, [setUpFor])

  const free = useMemo(() => (data?.clients ?? []).filter((c) => !data?.store.links[c.id]), [data])
  const suggested = setUpFor ? suggestClients(setUpFor, free) : []
  const needle = q.trim().toLowerCase()
  const found = needle
    ? free.filter((c) => !suggested.includes(c) && (c.name.toLowerCase().includes(needle) || nameScore(q, c.name) >= 0.5)).slice(0, 6)
    : []
  const linkTo = (c: OpsClient) => {
    if (setUpFor) void link(c.id, setUpFor).then((ok) => ok && openSetUp(null))
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!setUpFor) return
    if (name.trim().length < 2) return setErr('Write the client name.')
    if (!vaId) return setErr('Pick the accountant.')
    setErr(null)
    if (await create({ lead: setUpFor, name: name.trim(), vaId, city })) openSetUp(null)
  }

  return (
    <Dialog open={!!setUpFor} onOpenChange={(o) => !o && openSetUp(null)}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Set up {setUpFor} in Shadow Ops</DialogTitle>
          <DialogDescription>Link the Ops client if the team already added it. Create one only if it is not there.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">Already in Shadow Ops?</h3>
          {suggested.length > 0 ? (
            <ul className="divide-y rounded-xl border">
              {suggested.map((c) => (
                <ChoiceRow key={c.id} title={c.name} meta={clientMeta(c)} disabled={busy} onClick={() => linkTo(c)} />
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-muted-foreground">No Ops client with a similar name.</p>
          )}
          <SearchBox value={q} onChange={setQ} label="Search all Ops clients" />
          {found.length > 0 && (
            <ul className="divide-y rounded-xl border">
              {found.map((c) => (
                <ChoiceRow key={c.id} title={c.name} meta={clientMeta(c)} disabled={busy} onClick={() => linkTo(c)} />
              ))}
            </ul>
          )}
          {needle && !found.length && <p className="text-[13px] text-muted-foreground">No other client matches.</p>}
        </div>

        <form onSubmit={submit} className="flex flex-col gap-3 border-t pt-4">
          <h3 className="text-xs font-medium text-muted-foreground">Or create the client</h3>
          <div className="grid gap-1.5">
            <Label htmlFor="ops-name">Client name</Label>
            <Input id="ops-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Accountant</Label>
              <NativeSelect
                label="Accountant"
                value={vaId}
                onChange={setVaId}
                className="h-9 w-full"
                options={[{ value: '', label: 'Pick the accountant' }, ...(data?.vas ?? []).map((v) => ({ value: v.id, label: v.name }))]}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ops-city">City (optional)</Label>
              <Input id="ops-city" value={city} maxLength={60} onChange={(e) => setCity(e.target.value)} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Shadow adds it as Active, with the lead&apos;s GTM status as its stage, starting today, and notes it in the lead&apos;s Latest update. Add the WhatsApp group later on
            the client page.
          </p>
          {err && (
            <p role="alert" className="text-[13px] text-destructive">
              {err}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => openSetUp(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving...' : 'Create in Shadow Ops'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function LinkLeadDialog() {
  const { data: crm } = useGtm()
  const { linkLeadFor, openLinkLead, client, link, busy } = useOps()
  const [q, setQ] = useState('')
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear the search each time the dialog opens
    setQ('')
  }, [linkLeadFor])
  const c = linkLeadFor ? client(linkLeadFor) : undefined
  const suggested = c ? suggestLeads(c.name, crm.leads) : []
  const needle = q.trim().toLowerCase()
  const found = needle ? crm.leads.filter((l) => !suggested.includes(l) && l.brand.toLowerCase().includes(needle)).slice(0, 8) : []
  const pick = (l: Lead) => {
    if (linkLeadFor) void link(linkLeadFor, l.brand).then((ok) => ok && openLinkLead(null))
  }
  const meta = (l: Lead) => [l.status, l.owner].filter(Boolean).join(' · ')

  return (
    <Dialog open={!!c} onOpenChange={(o) => !o && openLinkLead(null)}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Link {c?.name} to a lead</DialogTitle>
          <DialogDescription>Pick the GTM lead this Ops client came from. Nothing in Ops changes.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {suggested.length > 0 ? (
            <ul className="divide-y rounded-xl border">
              {suggested.map((l) => (
                <ChoiceRow key={l.row} title={l.brand} meta={meta(l)} disabled={busy} onClick={() => pick(l)} />
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-muted-foreground">No lead with a similar name.</p>
          )}
          <SearchBox value={q} onChange={setQ} label="Search all leads" />
          {found.length > 0 && (
            <ul className="divide-y rounded-xl border">
              {found.map((l) => (
                <ChoiceRow key={l.row} title={l.brand} meta={meta(l)} disabled={busy} onClick={() => pick(l)} />
              ))}
            </ul>
          )}
          {needle && !found.length && <p className="text-[13px] text-muted-foreground">No other lead matches.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => openLinkLead(null)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
