'use client'
// Shadow GTM Weekly: demos, pilots, meetings and new leads per Monday to Sunday week (IST), with targets you can edit
// (kept in this browser) and an Excel download. Numbers come from lib/gtm/weekly.ts, a port of Raghav's weekly.js.
import { Fragment, useEffect, useMemo, useState } from 'react'
import { ChevronRight, Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { buildSheets, computeWeekly, LOGIC, makeXlsx, shortBrand, targetFor, TYPE_LABEL, type EventType, type TargetOverrides, type Week, type WeeklyEvent } from '@/lib/gtm/weekly'
import { cn } from '@/lib/utils'
import { useGtm } from './provider'
import { GtmTitle, Kpi, Pill } from './ui'

const TARGET_KEY = 'shadowGtmWeeklyTargets'
const TYPES: EventType[] = ['lead', 'iv', 'demo', 'pilot']

function Wow({ v }: { v: number | null }) {
  if (v == null) return null
  return <span className={cn('text-[11px] tabular-nums', v > 0 ? 'text-success' : v < 0 ? 'text-destructive' : 'text-muted-foreground')}>{v > 0 ? `+${v}` : v === 0 ? '±0' : v}</span>
}

function Vs({ actual, target }: { actual: number; target: number | null }) {
  if (target == null) return null
  return <span className={cn('text-[11px] tabular-nums', actual >= target ? 'text-success' : 'text-warning')}>{actual >= target ? 'met' : `${target - actual} short`}</span>
}

export function WeeklyView() {
  const { data, today, toast } = useGtm()
  const R = useMemo(() => computeWeekly(data, today), [data, today])
  const [over, setOver] = useState<TargetOverrides>({})
  const [open, setOpen] = useState<Record<number, boolean>>({})
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from localStorage after hydration
      setOver(JSON.parse(localStorage.getItem(TARGET_KEY) || '{}'))
    } catch {
      /* ignore */
    }
  }, [])

  const setTarget = (n: number, k: 'onb' | 'demo', v: string) =>
    setOver((o) => {
      const next = { ...o, [n]: { ...o[n], [k]: v } }
      try {
        localStorage.setItem(TARGET_KEY, JSON.stringify(next))
      } catch {
        /* ignore */
      }
      return next
    })
  const toggle = (n: number) => setOpen((o) => ({ ...o, [n]: !o[n] }))

  function download() {
    try {
      const bytes = makeXlsx(buildSheets(R, over))
      const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `neo-weekly-progress-${today}.xlsx`
      document.body.appendChild(a)
      a.click()
      setTimeout(() => {
        URL.revokeObjectURL(a.href)
        a.remove()
      }, 1500)
    } catch (e) {
      toast(`Download failed: ${(e as Error).message}`, 'error')
    }
  }

  const cur = R.weeks[R.cur] ?? R.weeks[R.weeks.length - 1]
  const prev = R.weeks[cur.n - 1]
  const nov = R.months.find((m) => m.key === '2026-11')
  const undatedStages = R.undated.filter((e) => e.type !== 'lead').length
  const weeks = [...R.weeks].reverse()

  return (
    <div className="flex flex-col gap-5">
      <GtmTitle title="Weekly" description="Week-on-week demos and onboardings (Kanban and Funnel are the cumulative snapshot). Open a week to see the brands counted.">
        <Button variant="outline" size="sm" onClick={download}>
          <Download aria-hidden /> Download Excel
        </Button>
      </GtmTitle>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi
          label={`Week ${cur.n} demos so far`}
          value={cur.count.demo}
          hint={
            <>
              {cur.label} · <Wow v={cur.wow.demo} /> vs Week {prev?.n ?? '·'} ({prev?.count.demo ?? 0})
            </>
          }
        />
        <Kpi
          label="Pilots started this week"
          value={cur.count.pilot}
          hint={
            <>
              <Wow v={cur.wow.pilot} /> vs last week ({prev?.count.pilot ?? 0})
            </>
          }
        />
        <Kpi
          label="Meetings / intent verified"
          value={cur.count.iv}
          hint={
            <>
              <Wow v={cur.wow.iv} /> vs last week ({prev?.count.iv ?? 0})
            </>
          }
        />
        <Kpi
          label="New leads"
          value={cur.count.lead}
          hint={
            <>
              <Wow v={cur.wow.lead} /> vs last week ({prev?.count.lead ?? 0})
            </>
          }
        />
        <Kpi
          label="November pilots (target 10)"
          value={`${nov?.count.pilot ?? 0} / 10`}
          tone={(nov?.count.pilot ?? 0) >= 10 ? 'success' : undefined}
          hint={(nov?.pilots ?? []).map(shortBrand).join(', ') || 'None yet'}
        />
        <Kpi label="Total so far" value={`${cur.cum.demo} · ${cur.cum.pilot}`} hint={`demos · pilots; ${cur.cum.lead} leads, ${cur.cum.iv} meetings`} />
      </div>

      <section className="anim-rise rounded-2xl border bg-card p-5">
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-2 py-2 font-medium">Week</th>
                {TYPES.map((t) => (
                  <th key={t} className="px-2 py-2 text-right font-medium whitespace-nowrap">
                    {t === 'lead' ? 'New leads' : t === 'iv' ? 'Meetings' : t === 'demo' ? 'Demos' : 'Pilots'}
                  </th>
                ))}
                <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Pilot target</th>
                <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Demo target</th>
                <th className="hidden px-2 py-2 text-right font-medium whitespace-nowrap lg:table-cell">Cumulative (leads · meetings · demos · pilots)</th>
              </tr>
            </thead>
            <tbody>
              {weeks.map((w) => (
                <Fragment key={w.n}>
                  <WeekRow w={w} open={!!open[w.n]} onToggle={() => toggle(w.n)} over={over} setTarget={setTarget} />
                  {open[w.n] && (
                    <tr className="border-b bg-secondary/30">
                      <td colSpan={8} className="px-3 py-3">
                        <WeekDetail w={w} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {R.undated.length > 0 ? (
                <>
                  <tr className="border-b">
                    <td className="px-2 py-2.5">
                      <button type="button" aria-expanded={!!open[-1]} onClick={() => toggle(-1)} className="inline-flex items-center gap-1 font-medium">
                        <ChevronRight className={cn('size-4 transition-transform', open[-1] && 'rotate-90')} aria-hidden /> Undated
                      </button>
                      <div className="pl-5 text-[11px] text-muted-foreground">could not be dated</div>
                    </td>
                    {TYPES.map((t) => (
                      <td key={t} className="px-2 py-2.5 text-right font-mono tabular-nums">
                        {R.undated.filter((e) => e.type === t).length}
                      </td>
                    ))}
                    <td colSpan={3} />
                  </tr>
                  {open[-1] && (
                    <tr className="border-b bg-secondary/30">
                      <td colSpan={8} className="px-3 py-3">
                        <EventList events={R.undated} />
                      </td>
                    </tr>
                  )}
                </>
              ) : (
                <tr>
                  <td colSpan={8} className="px-2 py-2.5 text-xs text-muted-foreground">
                    Undated: none. Every event could be dated.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="anim-rise rounded-2xl border bg-card p-5">
        <h2 className="mb-3 text-[16px] font-semibold tracking-[-0.01em]">Monthly pilots against target</h2>
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="px-2 py-2 font-medium">Month</th>
                <th className="px-2 py-2 text-right font-medium">Pilots</th>
                <th className="px-2 py-2 text-right font-medium">Target</th>
                <th className="px-2 py-2 font-medium">Against target</th>
                <th className="px-2 py-2 font-medium">Brands</th>
              </tr>
            </thead>
            <tbody>
              {R.months
                .filter((m) => m.tgtPilot != null)
                .map((m) => (
                  <tr key={m.key} className="border-b last:border-0">
                    <td className="px-2 py-2 font-medium">{m.label}</td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums">{m.count.pilot}</td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums">{m.tgtPilot}</td>
                    <td className="px-2 py-2">
                      <Vs actual={m.count.pilot} target={m.tgtPilot} />
                    </td>
                    <td className="px-2 py-2">{m.pilots.map(shortBrand).join(', ')}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="anim-rise rounded-2xl border bg-secondary/40 p-5 text-[13px]">
        <h2 className="mb-2 font-semibold">How this is counted</h2>
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-muted-foreground">
          {LOGIC.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
        {undatedStages > 0 && <p className="mt-2 font-medium">{undatedStages} stage items could not be dated and sit in the Undated row.</p>}
      </section>
    </div>
  )
}

function WeekRow({
  w,
  open,
  onToggle,
  over,
  setTarget,
}: {
  w: Week
  open: boolean
  onToggle: () => void
  over: TargetOverrides
  setTarget: (n: number, k: 'onb' | 'demo', v: string) => void
}) {
  const pt = targetFor(w, 'onb', over)
  const dt = targetFor(w, 'demo', over)
  return (
    <tr className={cn('border-b transition-colors hover:bg-secondary/40', w.current && 'bg-primary-soft/40', w.future && 'text-muted-foreground')}>
      <td className="px-2 py-2.5">
        <button type="button" aria-expanded={open} className="inline-flex items-center gap-1.5 font-medium" onClick={onToggle}>
          <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} aria-hidden />
          {w.n ? `Week ${w.n}` : 'Before Week 1'}
          {w.current && <Pill tone="blue">in progress</Pill>}
          {w.future && <Pill>upcoming</Pill>}
        </button>
        <div className="pl-5 text-[11px] text-muted-foreground">{w.label}</div>
      </td>
      {TYPES.map((t) => (
        <td key={t} className="px-2 py-2.5 text-right whitespace-nowrap">
          <span className={cn('font-mono tabular-nums', (t === 'demo' || t === 'pilot') && 'font-semibold')}>{w.count[t]}</span> <Wow v={w.wow[t]} />
        </td>
      ))}
      {(['onb', 'demo'] as const).map((k) => (
        <td key={k} className="px-2 py-2.5 text-right">
          {w.n > 0 && (
            <div className="flex items-center justify-end gap-1.5">
              <input
                aria-label={`Week ${w.n} ${k === 'onb' ? 'pilot' : 'demo'} target`}
                inputMode="numeric"
                value={over[w.n]?.[k] ?? w.tgt[k] ?? ''}
                onChange={(e) => setTarget(w.n, k, e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="·"
                title={w.tgt.src || 'No target on record. Type one; it is kept in this browser.'}
                className="h-7 w-11 rounded-md border bg-card px-1.5 text-right font-mono text-[12px] tabular-nums outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              />
              <Vs actual={k === 'onb' ? w.count.pilot : w.count.demo} target={k === 'onb' ? pt : dt} />
            </div>
          )}
        </td>
      ))}
      <td className="hidden px-2 py-2.5 text-right font-mono text-[12px] text-muted-foreground tabular-nums lg:table-cell">
        {w.cum.lead} · {w.cum.iv} · {w.cum.demo} · {w.cum.pilot}
      </td>
    </tr>
  )
}

function WeekDetail({ w }: { w: Week }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[11.5px] text-muted-foreground">
        Cumulative: {w.cum.lead} leads · {w.cum.iv} meetings · {w.cum.demo} demos · {w.cum.pilot} pilots{w.tgt.src ? ` · target source: ${w.tgt.src}` : ''}
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {(['demo', 'pilot', 'iv', 'lead'] as EventType[]).map((t) => (
          <div key={t}>
            <h3 className="mb-1 text-[12.5px] font-semibold">
              {TYPE_LABEL[t]} ({w.count[t]})
            </h3>
            {t === 'lead' && w.events.lead.length > 12 ? <p className="text-[12.5px]">{w.events.lead.map((e) => shortBrand(e.brand)).join(', ')}</p> : <EventList events={w.events[t]} />}
          </div>
        ))}
      </div>
    </div>
  )
}

function EventList({ events }: { events: WeeklyEvent[] }) {
  const { openLead } = useGtm()
  if (!events.length) return <p className="text-[12.5px] text-muted-foreground">None</p>
  return (
    <ul className="flex flex-col gap-1 text-[12.5px]">
      {events.map((e, i) => (
        <li key={`${e.row}-${e.type}-${i}`}>
          <button type="button" onClick={() => openLead(e.row)} className="text-left hover:underline">
            <b className="font-medium">{shortBrand(e.brand)}</b>
            {e.repeat ? ' (repeat)' : ''}
          </button>
          <span className="text-muted-foreground">
            {' '}
            · {e.date ?? 'undated'} · {e.stage}
            {e.owner ? ` · ${e.owner}` : ''}
          </span>
          {e.basis && <div className="text-[11px] text-muted-foreground">{e.basis}</div>}
        </li>
      ))}
    </ul>
  )
}
