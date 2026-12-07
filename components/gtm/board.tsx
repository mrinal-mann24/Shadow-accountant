'use client'
// Shadow GTM Kanban: filters, lead cards and the board. Dragging a card to another column changes its Status in the
// Sheet (same rules as Raghav's CRM: Pilot needs ONBOARDED logged first).
import { useMemo, useState } from 'react'
import { Check, Mail, Pencil, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { BUCKET_DESC, PATHS, PATH_DESC, STAGES, STAGE_DESC, STUCK } from '@/lib/gtm/constants'
import { areaOptions, boardColumns, columnOf, dropStatus, filterLeads, isOverdue, missingNext, ownerOptions, pathCounts, type FunnelFilter } from '@/lib/gtm/logic'
import type { Lead } from '@/lib/gtm/types'
import { cn } from '@/lib/utils'
import { OpsCardPill, OpsReadyStrip } from './ops-link'
import { Stars } from './panels'
import { useGtm } from './provider'
import { GtmTitle, NativeSelect, Pill, ScorePill, Segmented } from './ui'

/** The filtered leads for the board, funnel and likely pages. */
export function useFilteredLeads(): Lead[] {
  const { data, filters, today } = useGtm()
  return useMemo(() => filterLeads(data.leads, filters, today), [data.leads, filters, today])
}

/** Board mode, SMB / Enterprise, owner. Shared by Kanban and Funnel. */
export function ModeBar({ showMode = true }: { showMode?: boolean }) {
  const { data, filters, setFilters, mode, setMode } = useGtm()
  const owners = useMemo(() => ownerOptions(data.leads), [data.leads])
  return (
    <div className="flex flex-wrap items-center gap-2">
      {showMode && (
        <Segmented
          label="Board columns"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'stage', label: 'Detailed stages' },
            { value: 'bucket', label: 'TOFU / MOFU / BOFU', title: 'Buckets by Jev (jev-1.13.0, 16 Oct)' },
          ]}
        />
      )}
      <Segmented<FunnelFilter>
        label="Funnel"
        value={filters.funnel}
        onChange={(v) => setFilters({ funnel: v })}
        options={[
          { value: '', label: 'All' },
          { value: 'SMB', label: 'SMB' },
          { value: 'Enterprise', label: 'Enterprise' },
        ]}
      />
      <NativeSelect label="Owner (Sheet column Z)" value={filters.owner} onChange={(v) => setFilters({ owner: v })} options={owners} />
    </div>
  )
}

export function FiltersBar() {
  const { data, filters, setFilters, resetFilters } = useGtm()
  const areas = useMemo(() => areaOptions(data.leads), [data.leads])
  const counts = useMemo(() => pathCounts(data.leads), [data.leads])
  const partners = data.partners.map((p) => p.name).filter(Boolean)
  const active = !!(filters.q || filters.stage || filters.referrer || filters.area || filters.overdueOnly || filters.stuck || filters.path)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input aria-label="Search leads" value={filters.q} onChange={(e) => setFilters({ q: e.target.value })} placeholder="Search brand, contact, next step" className="h-8 bg-card pl-8 text-[13px]" />
        </div>
        <NativeSelect label="Stage" value={filters.stage} onChange={(v) => setFilters({ stage: v })} options={[{ value: '', label: 'All stages' }, ...STAGES.map((s) => ({ value: s, label: s }))]} />
        <NativeSelect
          label="Referrer"
          value={filters.referrer}
          onChange={(v) => setFilters({ referrer: v })}
          options={[{ value: '', label: 'Any referrer' }, { value: 'none', label: 'Direct (no referrer)' }, ...partners.map((p) => ({ value: p, label: p }))]}
        />
        {areas.length > 0 && <NativeSelect label="Area" value={filters.area} onChange={(v) => setFilters({ area: v })} options={[{ value: '', label: 'All areas' }, ...areas.map((a) => ({ value: a, label: a }))]} />}
        <NativeSelect
          label="Likely path"
          value={filters.path}
          onChange={(v) => setFilters({ path: v })}
          options={[{ value: '', label: 'Any path' }, ...PATHS.map((p) => ({ value: p, label: `${p}: ${PATH_DESC[p]}` })), { value: 'none', label: 'Path not set' }]}
        />
        <NativeSelect
          label="Stuck reason"
          value={filters.stuck}
          onChange={(v) => setFilters({ stuck: v })}
          options={[{ value: '', label: 'Stuck: any' }, { value: 'any', label: 'Has a stuck reason' }, ...STUCK.map((s) => ({ value: s, label: s }))]}
        />
        <button
          type="button"
          aria-pressed={filters.overdueOnly}
          onClick={() => setFilters({ overdueOnly: !filters.overdueOnly })}
          className={cn(
            'h-8 rounded-lg border px-2.5 text-[13px] transition-colors',
            filters.overdueOnly ? 'border-destructive/40 bg-destructive-soft text-destructive' : 'bg-card text-muted-foreground hover:text-foreground',
          )}
        >
          Overdue only
        </button>
        {active && (
          <Button variant="ghost" size="sm" onClick={resetFilters} className="h-8 text-[13px]">
            <X aria-hidden /> Clear
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Likely path: {[...PATHS, 'blank'].map((k) => `${k} ${counts[k] ?? 0}`).join(' · ')}
      </p>
    </div>
  )
}

export function BoardView() {
  const { mode, data, save, toast, canWrite, lead } = useGtm()
  const leads = useFilteredLeads()
  const columns = useMemo(() => boardColumns(mode, data.leads), [mode, data.leads])
  const [over, setOver] = useState<string | null>(null)

  function drop(col: string, row: number) {
    setOver(null)
    const l = lead(row)
    if (!l) return
    const r = dropStatus(l, col, mode)
    if (!r) return
    if ('error' in r) {
      toast(r.error, 'error')
      return
    }
    void save({ lead: l, updates: { Status: r.status }, log: `Moved ${l.status} → ${r.status} (Shadow GTM)` })
  }

  return (
    <div>
      <GtmTitle
        title="Kanban"
        description={canWrite ? 'Drag a card to another column to change its status, or open it to edit. Every change is saved to the Sheet with your name.' : 'Read-only copy of the Sheet.'}
      >
        <ModeBar />
      </GtmTitle>
      <FiltersBar />
      <OpsReadyStrip />
      <div className="mt-4 -mx-4 overflow-x-auto px-4 pb-4 md:-mx-8 md:px-8">
        <div className="flex min-w-max gap-3">
          {columns.map((col) => {
            const cards = leads.filter((l) => columnOf(l, mode) === col).sort((a, b) => b.score - a.score)
            const desc = mode === 'bucket' ? BUCKET_DESC[col] : STAGE_DESC[col]
            return (
              <section
                key={col}
                aria-label={`${col}, ${cards.length} leads`}
                onDragOver={(e) => {
                  if (!canWrite) return
                  e.preventDefault()
                  if (over !== col) setOver(col)
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  drop(col, Number(e.dataTransfer.getData('text/plain')))
                }}
                className={cn(
                  'flex w-[284px] shrink-0 flex-col rounded-2xl border bg-secondary/40 p-2 transition-colors duration-200',
                  over === col && 'border-primary/50 bg-primary-soft/60',
                )}
              >
                <header className="flex items-start justify-between gap-2 px-1.5 pt-1 pb-2" title={desc}>
                  <div className="min-w-0">
                    <h2 className="truncate text-[13px] font-semibold">{col}</h2>
                    {desc && <p className="truncate text-[11px] text-muted-foreground">{desc}</p>}
                  </div>
                  <span className="rounded-full bg-card px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">{cards.length}</span>
                </header>
                <div className="flex flex-col gap-2">
                  {cards.map((l) => (
                    <LeadCard key={l.row} lead={l} showStatus={mode === 'bucket'} />
                  ))}
                  {!cards.length && <p className="rounded-xl border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">None</p>}
                </div>
              </section>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function LeadCard({ lead: l, showStatus }: { lead: Lead; showStatus: boolean }) {
  const { openLead, openEdit, openDraft, canWrite, savingRows, today } = useGtm()
  const saving = savingRows.has(l.row)
  const od = isOverdue(l, today)
  const missing = missingNext(l)
  const owner = String(l.owner ?? '').trim() || 'Unassigned'
  return (
    <article
      draggable={canWrite && !saving}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', String(l.row))
        e.dataTransfer.effectAllowed = 'move'
      }}
      onClick={() => openLead(l.row)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') openLead(l.row)
      }}
      tabIndex={0}
      aria-label={`${l.brand}, score ${l.score}`}
      className={cn(
        'group lift cursor-pointer rounded-xl border bg-card p-3 text-left shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        canWrite && 'active:cursor-grabbing',
        saving && 'animate-pulse opacity-60 motion-reduce:animate-none',
      )}
    >
      <div className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 text-[13.5px] leading-snug font-semibold">{l.brand}</h3>
        <div className="flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
          <IconBtn label={`Draft follow-up for ${l.brand}`} onClick={() => openDraft(l.row)}>
            <Mail />
          </IconBtn>
          {canWrite && (
            <IconBtn label={`Edit ${l.brand}`} onClick={() => openEdit(l.row)}>
              <Pencil />
            </IconBtn>
          )}
        </div>
        <ScorePill score={l.score} verdict={l.verdict} confidence={l.confidence} />
      </div>
      {(l.likelyPath || l.stuckReason || l.onboarded || l.expansionStars || l.franchise) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {l.likelyPath && (
            <Pill tone="violet" title={`Likely path: ${PATH_DESC[l.likelyPath] ?? l.likelyPath}`}>
              {l.likelyPath}
            </Pill>
          )}
          {l.stuckReason && (
            <Pill tone="amber" title="Stuck reason">
              {l.stuckReason}
            </Pill>
          )}
          {l.onboarded && (
            <Pill tone="green" title="Onboarded (data access given)">
              <Check className="size-3" aria-hidden /> {l.onboarded}
            </Pill>
          )}
          <Stars lead={l} />
        </div>
      )}
      <OpsCardPill brand={l.brand} />
      <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
        <span title={l.bucketReason}>
          {l.bucket} {Math.round(l.bucketConf * 100)}%
        </span>
        {l.outlets ? ` · ${l.outlets} outlets` : ''}
        {showStatus ? ` · ${l.status}` : ''}
        {l.referrer ? ` · via ${l.referrer.split(' ')[0]}` : ''} · {owner}
      </p>
      <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
        {(l.contact || 'No contact').split(/[.,(]/)[0]} · Pending with {l.pendingWith || 'nobody'}
      </p>
      <div className="mt-2 border-t pt-2">
        <p className="line-clamp-2 text-[12.5px] leading-snug">{l.nextStep || <span className="text-muted-foreground">No next step</span>}</p>
        <p className={cn('mt-1 text-[11.5px] text-muted-foreground', od && 'font-medium text-destructive')}>
          ETA {l.etaRaw || 'none'}
          {od ? ' · overdue' : ''}
        </p>
      </div>
      {(missing || l.pilotGap) && (
        <div className="mt-2 rounded-md bg-destructive-soft px-2 py-1 text-[11.5px] font-medium text-destructive">
          {missing ? `Missing ${missing}` : l.pilotGap}
          {missing && l.pilotGap ? ` · ${l.pilotGap}` : ''}
        </div>
      )}
      {(l.parkReason || l.leadSource || l.referredBy) && (
        <div className="mt-1.5 flex flex-col gap-0.5 text-[11px] text-muted-foreground">
          {l.parkReason && <span>Park reason: {l.parkReason}</span>}
          {l.leadSource && (
            <span>
              Source: {l.leadSource}
              {l.sourceUrl && /^https?:\/\//i.test(l.sourceUrl) && (
                <>
                  {' · '}
                  <a href={l.sourceUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-primary hover:underline">
                    link
                  </a>
                </>
              )}
            </span>
          )}
          {l.referredBy && (
            <span>
              Referred by {l.referredBy}
              {l.countsForFee ? ` · counts for fee: ${l.countsForFee}` : ''}
            </span>
          )}
        </div>
      )}
    </article>
  )
}

function IconBtn({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground [&_svg]:size-3.5"
    >
      {children}
    </button>
  )
}
