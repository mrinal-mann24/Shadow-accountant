'use client'
// Shadow GTM Channel partners boards (VA EOD meeting, 7 Dec 2026): Partner journey, Leads by stage and Payouts.
// Read-only: a partner card opens the partner details, a lead card opens the lead drawer. Rules in lib/gtm/partner-board.ts.
import { useMemo, useState } from 'react'
import { EmptyState } from '@/components/admin/states'
import { rupees } from '@/lib/gtm/logic'
import { feeStatus, LEAD_COLUMN_DESC, LEAD_COLUMNS, leadColumn, PARTNER_COLUMNS, type ChannelTotals, type FeeStatus, type PartnerStats } from '@/lib/gtm/partner-board'
import type { Lead } from '@/lib/gtm/types'
import { cn } from '@/lib/utils'
import { useGtm } from './provider'
import { Kpi, NativeSelect, Pill } from './ui'

export function PartnerTotals({ totals }: { totals: ChannelTotals }) {
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
      <Kpi label="Shared" value={totals.counts.Shared} hint="Contact given" />
      <Kpi label="Connected" value={totals.counts.Connected} hint="Intent verified to demo" />
      <Kpi label="Committed" value={totals.counts.Committed} tone="success" hint="Pilot, Paid" />
      <Kpi label="Owed" value={rupees(totals.owed)} hint={totals.paid === undefined ? 'Paid: not tracked' : `Paid ${rupees(totals.paid)}`} />
    </div>
  )
}

function Column({ title, desc, count, muted, children }: { title: string; desc?: string; count: number; muted?: boolean; children: React.ReactNode }) {
  return (
    <section aria-label={`${title}, ${count}`} className="flex w-[260px] shrink-0 flex-col rounded-2xl border bg-secondary/40 p-2">
      <header className="flex items-start justify-between gap-2 px-1.5 pt-1 pb-2" title={desc}>
        <div className="min-w-0">
          <h2 className={cn('truncate text-[13px] font-semibold', muted && 'text-muted-foreground')}>{title}</h2>
          {desc && <p className="truncate text-[11px] text-muted-foreground">{desc}</p>}
        </div>
        <span className="rounded-full bg-card px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">{count}</span>
      </header>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  )
}

function Board({ children }: { children: React.ReactNode }) {
  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-4 md:-mx-8 md:px-8">
      <div className="flex min-w-max gap-3">{children}</div>
    </div>
  )
}

const None = () => <p className="rounded-xl border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">None</p>

function Clickable({ label, onOpen, highlight, children }: { label: string; onOpen: () => void; highlight?: boolean; children: React.ReactNode }) {
  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
      className={cn(
        'lift cursor-pointer rounded-xl border bg-card p-3 text-left text-[12px] leading-relaxed shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        highlight && 'border-primary/40',
      )}
    >
      {children}
    </article>
  )
}

/* ---------------- Partner journey ---------------- */

export function PartnerJourney({ stats, onOpen }: { stats: PartnerStats[]; onOpen: (name: string) => void }) {
  const [owner, setOwner] = useState('')
  const owners = useMemo(() => [...new Set(stats.map((s) => s.partner.owner?.trim() || ''))].filter(Boolean).sort(), [stats])
  const shown = owner ? stats.filter((s) => (s.partner.owner?.trim() || '') === owner) : stats
  return (
    <div>
      {owners.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          <NativeSelect label="Owner" value={owner} onChange={setOwner} options={[{ value: '', label: 'Any owner' }, ...owners.map((o) => ({ value: o, label: o }))]} />
        </div>
      )}
      <Board>
        {PARTNER_COLUMNS.map((col) => {
          const cards = shown.filter((s) => s.column === col).sort((a, b) => b.leads.length - a.leads.length || a.partner.name.localeCompare(b.partner.name))
          return (
            <Column key={col} title={col} count={cards.length} muted={col === 'Parked / Discard'}>
              {cards.map((s, i) => (
                <PartnerTile key={`${s.partner.name}-${i}`} s={s} onOpen={onOpen} />
              ))}
              {!cards.length && <None />}
            </Column>
          )
        })}
      </Board>
      <p className="text-xs text-muted-foreground">Columns follow the Stage column in the Channel partners tab. Open a card for the partner&apos;s full details.</p>
    </div>
  )
}

function PartnerTile({ s, onOpen }: { s: PartnerStats; onOpen: (name: string) => void }) {
  const p = s.partner
  const meta = [p.type, p.owner].filter(Boolean).join(' · ')
  return (
    <Clickable label={`${p.name}, ${s.leads.length} leads`} onOpen={() => onOpen(p.name)} highlight={s.counts.Committed > 0}>
      <h3 className="text-[13.5px] leading-snug font-semibold">
        {p.name}
        {p.org && <span className="font-normal text-muted-foreground"> · {p.org}</span>}
      </h3>
      {meta && <p className="line-clamp-2 text-muted-foreground">{meta}</p>}
      {s.leads.length ? (
        <p className="mt-1 tabular-nums">
          Shared {s.counts.Shared} · Connected {s.counts.Connected} · Committed {s.counts.Committed}
          {s.counts.Dropped > 0 && <span className="text-muted-foreground"> · Dropped {s.counts.Dropped}</span>}
        </p>
      ) : (
        <p className="mt-1 text-muted-foreground">No leads yet</p>
      )}
      {s.owed > 0 && (
        <div className="mt-2 border-t pt-2">
          Owed <span className="font-mono font-medium tabular-nums">{rupees(s.owed)}</span>
          <span className="block text-muted-foreground">{s.paid === undefined ? 'Paid: not tracked' : `Paid ${rupees(s.paid)} · Balance ${rupees(s.balance)}`}</span>
        </div>
      )}
      {p.terms && (
        <Pill tone="blue" title={p.terms} className="mt-2 h-auto max-w-full py-0.5 whitespace-normal">
          <span className="line-clamp-2">{p.terms}</span>
        </Pill>
      )}
    </Clickable>
  )
}

/* ---------------- Leads by stage ---------------- */

const FEE_TONE: Record<FeeStatus, 'green' | 'amber' | 'grey'> = { Owed: 'green', Potential: 'amber', No: 'grey' }

export function LeadsByStage({ stats }: { stats: PartnerStats[] }) {
  const { openLead } = useGtm()
  const [picked, setWho] = useState('')
  const withLeads = stats.filter((s) => s.leads.length > 0)
  // After a Sheet refresh the picked partner may be gone or have no leads: fall back to all partners.
  const who = withLeads.some((s) => s.partner.name === picked) ? picked : ''
  const leads: Lead[] = (who ? withLeads.filter((s) => s.partner.name === who) : withLeads).flatMap((s) => s.leads)
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        <NativeSelect
          label="Partner"
          value={who}
          onChange={setWho}
          options={[{ value: '', label: 'All partners' }, ...withLeads.map((s) => ({ value: s.partner.name, label: `${s.partner.name} (${s.leads.length})` }))]}
        />
      </div>
      {leads.length ? (
        <Board>
          {LEAD_COLUMNS.map((col) => {
            const cards = leads.filter((l) => leadColumn(l.status) === col).sort((a, b) => b.score - a.score)
            return (
              <Column key={col} title={col} desc={LEAD_COLUMN_DESC[col]} count={cards.length} muted={col === 'Dropped'}>
                {cards.map((l) => {
                  const fee = feeStatus(l)
                  return (
                    <Clickable key={l.row} label={`${l.brand}, ${l.status}`} onOpen={() => openLead(l.row)}>
                      <h3 className="text-[13.5px] leading-snug font-semibold">{l.brand}</h3>
                      <p className="text-muted-foreground">
                        {l.status}
                        {l.referrer ? ` · via ${l.referrer}` : ''}
                      </p>
                      {fee && (
                        <Pill tone={FEE_TONE[fee]} title={l.countsForFee} className="mt-1.5">
                          Fee: {fee}
                        </Pill>
                      )}
                    </Clickable>
                  )
                })}
                {!cards.length && <None />}
              </Column>
            )
          })}
        </Board>
      ) : (
        <EmptyState>No referred leads in the CRM yet.</EmptyState>
      )}
      <p className="text-xs text-muted-foreground">Fee status comes from the Counts for fee column. Open a lead to change its stage.</p>
    </div>
  )
}

/* ---------------- Payouts ---------------- */

export function Payouts({ stats, totals, onOpen }: { stats: PartnerStats[]; totals: ChannelTotals; onOpen: (name: string) => void }) {
  const rows = stats.filter((s) => s.leads.length > 0 || s.owed > 0 || s.paid !== undefined).sort((a, b) => b.owed - a.owed || b.leads.length - a.leads.length)
  const money = (n: number | undefined) => (n === undefined ? <span className="text-muted-foreground">-</span> : rupees(n))
  const num = 'px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap'
  return (
    <div>
      {rows.length ? (
        <div className="-mx-1 overflow-x-auto rounded-2xl border bg-card">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                {['Partner', 'Terms', 'Shared', 'Connected', 'Committed', 'Dropped', 'Owed', 'Paid', 'Balance'].map((h, i) => (
                  <th key={h} className={cn('px-2 py-2 font-medium whitespace-nowrap', i > 1 && 'text-right')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="[&_tr]:border-b [&_tr:last-child]:border-0">
              <tr className="bg-secondary/40 font-medium">
                <td className="px-2 py-2">Total</td>
                <td />
                <td className={num}>{totals.counts.Shared}</td>
                <td className={num}>{totals.counts.Connected}</td>
                <td className={num}>{totals.counts.Committed}</td>
                <td className={num}>{totals.counts.Dropped}</td>
                <td className={num}>{rupees(totals.owed)}</td>
                <td className={num}>{money(totals.paid)}</td>
                <td className={num}>{money(totals.balance)}</td>
              </tr>
              {rows.map((s, i) => (
                <tr key={`${s.partner.name}-${i}`} className="transition-colors hover:bg-secondary/60">
                  <td className="px-2 py-2">
                    <button type="button" onClick={() => onOpen(s.partner.name)} className="text-left font-medium hover:text-primary hover:underline focus-visible:rounded focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
                      {s.partner.name}
                    </button>
                  </td>
                  <td className="max-w-[240px] px-2 py-2 text-muted-foreground">
                    <span className="line-clamp-2" title={s.partner.terms}>
                      {s.partner.terms || 'Not set'}
                    </span>
                  </td>
                  <td className={num}>{s.counts.Shared}</td>
                  <td className={num}>{s.counts.Connected}</td>
                  <td className={num}>{s.counts.Committed}</td>
                  <td className={num}>{s.counts.Dropped}</td>
                  <td className={num}>{rupees(s.owed)}</td>
                  <td className={num}>{money(s.paid)}</td>
                  <td className={num}>{money(s.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState>No partner has referred a lead yet.</EmptyState>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Owed = leads marked Owed in Counts for fee × the partner&apos;s rate (Rs 10,000 when Terms has no amount). Paid reads a &quot;Paid (Rs)&quot; column in the Channel partners tab; until it exists, Paid shows &quot;-&quot;.
      </p>
    </div>
  )
}
