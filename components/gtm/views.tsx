'use client'
// Shadow GTM pages other than Kanban, Weekly and Chat: Funnel, Likely to convert, Channel partners, Non-restaurant, Social agitation,
// Sentiment and the Stage guide. Same counting rules as Raghav's CRM (lib/gtm/logic.ts).
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { EmptyState } from '@/components/admin/states'
import { APPENDIX, PATHS, PATH_DESC, SCORE_RUBRIC, SENTIMENT_COLUMNS } from '@/lib/gtm/constants'
import { boardColumns, funnelStats, isOverdue, partnerSummary, rupees } from '@/lib/gtm/logic'
import { channelTotals, partnerStats } from '@/lib/gtm/partner-board'
import type { Lead, Partner, SocialPost, WaMetrics, WaSentiment } from '@/lib/gtm/types'
import { cn } from '@/lib/utils'
import { FiltersBar, ModeBar, useFilteredLeads } from './board'
import { LeadsByStage, PartnerJourney, PartnerTotals, Payouts } from './partners-board'
import { useGtm } from './provider'
import { GtmTitle, Kpi, leadRowProps, Pill, Segmented, sentimentTone, verdictTone } from './ui'

function Card({ title, description, action, children, className }: { title?: React.ReactNode; description?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn('anim-rise rounded-2xl border bg-card p-5', className)}>
      {(title || action) && (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            {title && <h2 className="text-[16px] font-semibold tracking-[-0.01em]">{title}</h2>}
            {description && <p className="mt-0.5 text-[13px] text-muted-foreground">{description}</p>}
          </div>
          {action}
        </div>
      )}
      {!title && !action && description && <p className="mb-3 text-[13px] text-muted-foreground">{description}</p>}
      {children}
    </section>
  )
}

function T({ head, children, className }: { head: React.ReactNode[]; children: React.ReactNode; className?: string }) {
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className={cn('w-full border-collapse text-[13px]', className)}>
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            {head.map((h, i) => (
              <th key={i} className="px-2 py-2 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&_td]:px-2 [&_td]:py-2 [&_td]:align-top [&_tr]:border-b [&_tr:last-child]:border-0">{children}</tbody>
      </table>
    </div>
  )
}

/* ---------------- Funnel ---------------- */

export function FunnelView() {
  const { mode, data, today, openLead } = useGtm()
  const leads = useFilteredLeads()
  const columns = useMemo(() => boardColumns(mode, data.leads), [mode, data.leads])
  const s = useMemo(() => funnelStats(leads, columns, mode, today), [leads, columns, mode, today])
  const max = Math.max(1, ...s.rows.map((r) => r.count), s.parked)
  return (
    <div className="flex flex-col gap-5">
      <GtmTitle title="Funnel" description="Where the filtered leads sit now, and how many reached each stage or further.">
        <ModeBar />
      </GtmTitle>
      <FiltersBar />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Kpi label="Leads" value={s.total} />
        <Kpi label="Active" value={s.active} />
        <Kpi label="Hot (score 60+)" value={s.hot} tone="success" />
        <Kpi label="Overdue next steps" value={s.overdue.length} tone={s.overdue.length ? 'danger' : undefined} />
        <Kpi label="Parked" value={s.parked} />
      </div>
      <Card
        title={mode === 'bucket' ? 'Funnel buckets and conversion' : 'Stage counts and conversion'}
        description={`"Reached" counts leads at that ${mode === 'bucket' ? 'bucket' : 'stage'} or further (parked excluded). Stage history is not in the Sheet, so this is a current-state funnel.${mode === 'bucket' ? " Buckets are Jev's per-lead classification (jev-1.13.0, 16 Oct), not the Status label." : ''}`}
      >
        <T head={[mode === 'bucket' ? 'Bucket' : 'Stage', 'Now in stage', 'Reached this or later', 'Conversion from previous']}>
          {s.rows.map((r) => (
            <tr key={r.column}>
              <td className="font-medium whitespace-nowrap">{r.column}</td>
              <td className="w-[45%]">
                <Bar value={r.count} max={max} />
              </td>
              <td className="font-mono tabular-nums">{r.reached}</td>
              <td className="font-mono tabular-nums">{r.conversion == null ? '·' : `${r.conversion}%`}</td>
            </tr>
          ))}
          <tr>
            <td className="font-medium">Parked</td>
            <td>
              <Bar value={s.parked} max={max} muted />
            </td>
            <td>·</td>
            <td>·</td>
          </tr>
        </T>
      </Card>
      <Card title={`Overdue next steps (${s.overdue.length})`}>
        {s.overdue.length ? (
          <T head={['Brand', 'ETA', 'Next step', 'Pending with']}>
            {s.overdue.map((l) => (
              <tr key={l.row} {...leadRowProps(openLead, l.row)}>
                <td className="font-medium">{l.brand}</td>
                <td className="whitespace-nowrap text-destructive">{l.etaRaw}</td>
                <td>{l.nextStep}</td>
                <td>{l.pendingWith}</td>
              </tr>
            ))}
          </T>
        ) : (
          <EmptyState>No overdue next steps.</EmptyState>
        )}
      </Card>
    </div>
  )
}

function Bar({ value, max, muted }: { value: number; max: number; muted?: boolean }) {
  return (
    <div className="h-6 overflow-hidden rounded-md bg-secondary">
      <div
        className={cn('anim-grow flex h-full items-center rounded-md px-2 font-mono text-[11px] font-medium tabular-nums', muted ? 'bg-muted-foreground/30' : 'bg-primary text-primary-foreground')}
        style={{ width: `${Math.max(8, (value / max) * 100)}%` }}
      >
        {value}
      </div>
    </div>
  )
}

/* ---------------- Likely to convert ---------------- */

export function LikelyView() {
  const { openLead, today } = useGtm()
  const leads = useFilteredLeads()
  const sorted = useMemo(() => leads.filter((l) => l.stage !== 'Parked').sort((a, b) => b.score - a.score), [leads])
  const [showRubric, setShowRubric] = useState(false)
  return (
    <div className="flex flex-col gap-5">
      <GtmTitle title="Likely to convert" description="Active leads ranked by score. Hot is 60 and above, Warm 40 to 59, Cold below 40.">
        <ModeBar showMode={false} />
      </GtmTitle>
      <FiltersBar />
      <Card
        title={`${sorted.length} leads`}
        action={
          <button type="button" onClick={() => setShowRubric((v) => !v)} aria-expanded={showRubric} className="inline-flex items-center gap-1 text-[13px] text-primary hover:underline">
            How the score works <ChevronDown className={cn('size-4 transition-transform', showRubric && 'rotate-180')} aria-hidden />
          </button>
        }
      >
        {showRubric && <p className="mb-4 rounded-xl bg-secondary/60 p-3 text-[13px] leading-relaxed text-muted-foreground">{SCORE_RUBRIC}</p>}
        {sorted.length ? (
          <T head={['#', 'Brand', 'Score', 'Verdict', 'Confidence', 'Stage', 'Next step']}>
            {sorted.map((l, i) => (
              <tr key={l.row} {...leadRowProps(openLead, l.row)}>
                <td className="font-mono text-muted-foreground tabular-nums">{i + 1}</td>
                <td className="font-medium">{l.brand}</td>
                <td>
                  <ScoreBar score={l.score} verdict={l.verdict} />
                </td>
                <td>
                  <Pill tone={verdictTone(l.verdict)}>{l.verdict}</Pill>
                </td>
                <td className="text-muted-foreground">{l.confidence}</td>
                <td className="whitespace-nowrap">{l.stage}</td>
                <td className={cn('min-w-[220px]', isOverdue(l, today) && 'text-destructive')}>{l.nextStep}</td>
              </tr>
            ))}
          </T>
        ) : (
          <EmptyState>No leads match these filters.</EmptyState>
        )}
      </Card>
    </div>
  )
}

function ScoreBar({ score, verdict }: { score: number; verdict: string }) {
  return (
    <div className="flex w-28 items-center gap-2">
      <span className="w-7 font-mono font-medium tabular-nums">{score}</span>
      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
        <span
          className={cn('block h-full rounded-full', verdict === 'Hot' ? 'bg-success' : verdict === 'Warm' ? 'bg-warning' : 'bg-muted-foreground/40')}
          style={{ width: `${Math.max(0, Math.min(100, score))}%` }}
        />
      </span>
    </div>
  )
}

/* ---------------- Channel partners ---------------- */

type PartnerTab = 'journey' | 'leads' | 'payouts' | 'details'

export function PartnersView() {
  const { data } = useGtm()
  const [tab, setTab] = useState<PartnerTab>('journey')
  const [open, setOpen] = useState<string | null>(null)
  const openRef = useRef<HTMLDivElement>(null)
  const stats = useMemo(() => data.partners.map((p) => partnerStats(p, data.leads)), [data.partners, data.leads])
  const totals = useMemo(() => channelTotals(stats), [stats])
  const opened = open ? data.partners.find((p) => p.name === open) : undefined

  // Keyed on the name, not the partner object: a Sheet refresh makes new objects and must not scroll the page again.
  useEffect(() => {
    if (!open) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    openRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
  }, [open])

  return (
    <div className="flex flex-col gap-5">
      <GtmTitle
        title="Channel partners"
        description={`${data.partners.length} partners, ${totals.leads} referred leads. Who referred which leads, where they are, and what is owed.`}
      >
        <Segmented<PartnerTab>
          label="Channel partners view"
          value={tab}
          onChange={(v) => {
            setTab(v)
            setOpen(null)
          }}
          options={[
            { value: 'journey', label: 'Partner journey' },
            { value: 'leads', label: 'Leads by stage' },
            { value: 'payouts', label: 'Payouts' },
            { value: 'details', label: 'All details' },
          ]}
        />
      </GtmTitle>
      {!data.partners.length ? (
        <EmptyState>No channel partners in the CRM.</EmptyState>
      ) : tab === 'details' ? (
        data.partners.map((p, i) => <PartnerCard key={`${p.name}-${i}`} partner={p} />)
      ) : (
        <div>
          <PartnerTotals totals={totals} />
          {tab === 'journey' && <PartnerJourney stats={stats} onOpen={setOpen} />}
          {tab === 'leads' && <LeadsByStage stats={stats} />}
          {tab === 'payouts' && <Payouts stats={stats} totals={totals} onOpen={setOpen} />}
          {opened && (
            <div ref={openRef} className="mt-5 scroll-mt-4">
              <div className="mb-2 flex justify-end">
                <button type="button" onClick={() => setOpen(null)} className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground">
                  <X className="size-4" aria-hidden /> Close {opened.name}
                </button>
              </div>
              <PartnerCard partner={opened} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function PartnerCard({ partner: p }: { partner: Partner }) {
  const { data, openLead } = useGtm()
  const s = useMemo(() => partnerSummary(p, data.leads), [p, data.leads])
  const flags = new Set(p.flags ?? [])
  const [showList, setShowList] = useState(false)
  const feeRow = (l: Lead, c: 'Earned' | 'Pending' | 'No') => (
    <tr key={`${c}-${l.row}`} {...leadRowProps(openLead, l.row)}>
      <td className="font-medium">
        {l.brand}
        {flags.has(l.brand.split(' (')[0]) && (
          <Pill tone="amber" className="ml-1.5">
            judgement call
          </Pill>
        )}
      </td>
      <td>{l.countsForFee || 'Pending (call not yet connected)'}</td>
      <td>
        <Pill tone={c === 'Earned' ? 'green' : c === 'No' ? 'grey' : 'amber'}>{c}</Pill>
      </td>
    </tr>
  )
  return (
    <Card
      title={
        <>
          {p.name} {p.org && <span className="font-normal text-muted-foreground">· {p.org}</span>}
        </>
      }
      action={
        p.terms ? (
          <Pill tone="blue" className="h-auto max-w-full shrink rounded-lg py-0.5 whitespace-normal">
            {p.terms}
          </Pill>
        ) : undefined
      }
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Leads in CRM" value={s.leads.length} />
        <Kpi label="On their list" value={p.referredListCount ?? 0} />
        <Kpi label="Earned (connected)" value={s.earned.length} tone="success" />
        <Kpi label="Owed" value={rupees(s.owed)} hint={`Paid ${rupees(p.paid)}`} />
      </div>
      <PartnerDetails partner={p} />
      {p.owedNote && <p className="mt-3 text-[13px]">{p.owedNote}</p>}
      {p.update && <p className="mt-1 text-[13px] text-muted-foreground">Latest: {p.update}</p>}
      {s.leads.length > 0 && (
        <>
          <h3 className="mt-5 mb-1 text-[13px] font-semibold">Referral fee</h3>
          <T head={['Lead', 'Counts for fee', 'Status']}>
            {s.earned.map((l) => feeRow(l, 'Earned'))}
            {s.pending.map((l) => feeRow(l, 'Pending'))}
            {s.no.map((l) => feeRow(l, 'No'))}
          </T>
          <h3 className="mt-5 mb-1 text-[13px] font-semibold">Referred leads in the CRM</h3>
          <T head={['Brand', 'Stage', 'Score', 'Next step']}>
            {s.leads.map((l) => (
              <tr key={l.row} {...leadRowProps(openLead, l.row)}>
                <td className="font-medium">{l.brand}</td>
                <td className="whitespace-nowrap">{l.stage}</td>
                <td className="font-mono tabular-nums">{l.score}</td>
                <td>{l.nextStep}</td>
              </tr>
            ))}
          </T>
        </>
      )}
      {p.referralList.length > 0 && (
        <div className="mt-4">
          <button type="button" onClick={() => setShowList((v) => !v)} aria-expanded={showList} className="inline-flex items-center gap-1 text-[13px] text-primary hover:underline">
            Full referral list ({p.referralList.length}) <ChevronDown className={cn('size-4 transition-transform', showList && 'rotate-180')} aria-hidden />
          </button>
          {showList && (
            <div className="mt-2">
              <T head={['#', 'Brand', 'Outlets', 'Contact', 'Update']}>
                {p.referralList.map((r, i) => (
                  <tr key={`${r.n ?? i}-${r.brand}-${i}`}>
                    <td className="font-mono text-muted-foreground tabular-nums">{r.n}</td>
                    <td className="font-medium">{r.brand}</td>
                    <td>{r.outlets}</td>
                    <td>{[r.contact, r.role].filter(Boolean).join(' ')}</td>
                    <td>{String(r.update ?? '').split('| Earlier')[0]}</td>
                  </tr>
                ))}
              </T>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}

/** The Channel partners tab columns: who the partner is, where the relationship stands and what happens next. */
function PartnerDetails({ partner: p }: { partner: Partner }) {
  const rows: [string, React.ReactNode][] = []
  if (p.type) rows.push(['Type', p.type])
  if (p.status) rows.push(['Status', p.status])
  if (p.stage) rows.push(['Stage', p.stage])
  if (p.contact) rows.push(['Contact', p.contact])
  if (p.link) rows.push(['Link', <Linkify key="link" text={p.link} />])
  if (p.nextStep) rows.push(['Next step', p.nextStep])
  if (p.eta) rows.push(['ETA', p.eta])
  if (p.owner) rows.push(['Owner', p.owner])
  if (!rows.length) return null
  return (
    <dl className="mt-4 grid grid-cols-[90px_1fr] gap-x-3 gap-y-1.5 text-[13px] md:grid-cols-[90px_1fr_90px_1fr]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/* ---------------- Non-restaurant ---------------- */

function Linkify({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s;]+)/g)
  return (
    <>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="break-all text-primary hover:underline">
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  )
}

export function NonRestaurantView() {
  const { data } = useGtm()
  const firms = data.nonRestaurant
  return (
    <div className="flex flex-col gap-5">
      <GtmTitle title="Non-restaurant" description={`Incubators, VCs and CA firms. Separate from the restaurant board and stats. ${firms.length} firms.`} />
      {firms.length ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {firms.map((n, i) => {
            const rows: [string, string | undefined][] = [
              ['Contacts', n.contacts],
              ['Profile', n.profile],
              ['Their needs', n.needs],
              ['Commercials', n.commercials],
              ['Next step', n.nextStep],
              ['Pending with', n.pendingWith],
              ['ETA', n.eta],
              ['Latest update', n.update],
              ['Source', n.source],
            ]
            return (
              <Card
                key={`${n.firm}-${i}`}
                title={
                  <>
                    {n.firm} {n.segment && <span className="font-normal text-muted-foreground">· {n.segment}</span>}
                  </>
                }
                action={n.status ? <Pill tone="blue">{n.status}</Pill> : undefined}
              >
                <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-[13px]">
                  {rows
                    .filter(([, v]) => v)
                    .map(([k, v]) => (
                      <div key={k} className="contents">
                        <dt className="text-muted-foreground">{k}</dt>
                        <dd className="min-w-0 break-words">
                          <Linkify text={String(v)} />
                        </dd>
                      </div>
                    ))}
                </dl>
              </Card>
            )
          })}
        </div>
      ) : (
        <EmptyState>No non-restaurant firms in the CRM.</EmptyState>
      )}
    </div>
  )
}


/* ---------------- Social agitation ---------------- */

/** The Sheet's "Social agitation" tab: brands that complained in public, and our outreach to each. */
export function SocialView() {
  const { data } = useGtm()
  const posts = data.social
  const inCrm = posts.filter((p) => /^y/i.test(p.inMainCrm ?? '')).length
  return (
    <div className="flex flex-col gap-5">
      <GtmTitle
        title="Social agitation"
        description={`Restaurant brands that posted about an accounting or reconciliation problem, and how we reached out. ${posts.length} brands, ${inCrm} also on the main board.`}
      />
      {posts.length ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {posts.map((p, i) => (
            <SocialCard key={`${p.brand}-${i}`} post={p} />
          ))}
        </div>
      ) : (
        <EmptyState>No brands in the Social agitation tab.</EmptyState>
      )}
    </div>
  )
}

function SocialCard({ post: p }: { post: SocialPost }) {
  const outlets = p.outlets && (/^\d+$/.test(p.outlets) ? `${p.outlets} outlets` : p.outlets)
  const sub = [outlets, p.city, p.platform].filter(Boolean).join(' · ')
  const rows: [string, React.ReactNode][] = []
  if (p.handle) rows.push(['Person', p.handle])
  if (p.problem) rows.push(['Problem', p.problem])
  if (p.offer) rows.push(['What we offer', p.offer])
  if (p.howReached) rows.push(['How we reached', p.howReached])
  if (p.pendingAt) rows.push(['Pending at', p.pendingAt])
  if (p.lastUpdate) rows.push(['Last update', p.lastUpdate])
  if (p.verdict) rows.push(['Jev verdict', [p.verdict, p.verdictConf && `(${p.verdictConf})`].filter(Boolean).join(' ')])
  if (p.dripChannel || p.dripDue) rows.push(['Drip', [p.dripChannel, p.dripDue && `step 1 due ${p.dripDue}`].filter(Boolean).join(', ')])
  if (p.inMainCrm) rows.push(['On main board', p.inMainCrm])
  if (p.postDate || p.addedOn) rows.push(['Dates', [p.postDate && `posted ${p.postDate}`, p.addedOn && `added ${p.addedOn}`].filter(Boolean).join(', ')])
  if (p.postUrl) rows.push(['Post', <Linkify key="url" text={p.postUrl} />])
  return (
    <Card
      title={
        <>
          {p.brand} {sub && <span className="font-normal text-muted-foreground">· {sub}</span>}
        </>
      }
      action={p.status ? <Pill tone="blue">{p.status}</Pill> : undefined}
    >
      <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}

/* ---------------- Sentiment ---------------- */

const WA_KEY = 'shadowGtmWaMoves'

export function SentimentView() {
  const { data, openLead } = useGtm()
  const [moves, setMoves] = useState<Record<string, string>>({})
  const [over, setOver] = useState<string | null>(null)
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from localStorage after hydration
      setMoves(JSON.parse(localStorage.getItem(WA_KEY) || '{}'))
    } catch {
      /* ignore */
    }
  }, [])
  const move = (id: string, col: string) => {
    setOver(null)
    setMoves((m) => {
      const next = { ...m, [id]: col }
      try {
        localStorage.setItem(WA_KEY, JSON.stringify(next))
      } catch {
        /* ignore */
      }
      return next
    })
  }
  const colOf = (w: WaSentiment) => moves[w.id] || w.label
  const byLabel = (k: string) => data.leads.filter((l) => l.sentiment.label === k)
  const leadRows = (['warm', 'neutral', 'cooling', 'at risk'] as const).flatMap(byLabel)

  return (
    <div className="flex flex-col gap-5">
      <GtmTitle title="Sentiment" description="How customers sound on WhatsApp, and a hint from the CRM notes for every lead." />
      <Card
        title="WhatsApp group sentiment"
        description="WhatsApp is read-only here; demo-completed and onboarded customers only. Drag a card or use its menu to move it. Moves are saved in this browser only."
      >
        <div className="-mx-5 overflow-x-auto px-5 pb-2">
          <div className="flex min-w-max gap-3">
            {SENTIMENT_COLUMNS.map((k) => {
              const cards = data.waSentiment.filter((w) => colOf(w) === k)
              return (
                <section
                  key={k}
                  aria-label={`${k}, ${cards.length}`}
                  onDragOver={(e) => {
                    e.preventDefault()
                    if (over !== k) setOver(k)
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null)
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    const id = e.dataTransfer.getData('text/plain')
                    if (id) move(id, k)
                  }}
                  className={cn('flex w-[280px] shrink-0 flex-col gap-2 rounded-2xl border bg-secondary/40 p-2 transition-colors', over === k && 'border-primary/50 bg-primary-soft/60')}
                >
                  <header className="flex items-center justify-between px-1.5 pt-1 pb-1">
                    <Pill tone={sentimentTone(k)} className="capitalize">
                      {k}
                    </Pill>
                    <span className="rounded-full bg-card px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">{cards.length}</span>
                  </header>
                  {cards.map((w) => (
                    <WaCard key={w.id} w={w} current={k} onMove={(c) => move(w.id, c)} />
                  ))}
                  {!cards.length && <p className="rounded-xl border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">None</p>}
                </section>
              )
            })}
          </div>
        </div>
      </Card>
      <Card
        title="Lead sentiment from CRM notes"
        description={`Not from WhatsApp. Classified from the latest-update text in the Sheet with a keyword rubric; treat it as a hint. Warm ${byLabel('warm').length} · Neutral ${byLabel('neutral').length} · Cooling ${byLabel('cooling').length} · At risk ${byLabel('at risk').length}`}
      >
        {leadRows.length ? (
          <T head={['Brand', 'Sentiment', 'Confidence', 'Reason', 'Last note']}>
            {leadRows.map((l) => (
              <tr key={l.row} {...leadRowProps(openLead, l.row)}>
                <td className="font-medium">{l.brand}</td>
                <td>
                  <Pill tone={sentimentTone(l.sentiment.label)} className="capitalize">
                    {l.sentiment.label}
                  </Pill>
                </td>
                <td className="text-muted-foreground">{l.sentiment.confidence}</td>
                <td>{l.sentiment.reason}</td>
                <td className="whitespace-nowrap text-muted-foreground">{l.sentiment.lastDate}</td>
              </tr>
            ))}
          </T>
        ) : (
          <EmptyState>No lead sentiment yet.</EmptyState>
        )}
      </Card>
    </div>
  )
}

function WaCard({ w, current, onMove }: { w: WaSentiment; current: string; onMove: (col: string) => void }) {
  return (
    <article
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', w.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      className="rounded-xl border bg-card p-3 text-[12.5px] shadow-xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[13.5px] font-semibold">{w.company}</h3>
          {w.contact && <p className="text-[11.5px] text-muted-foreground">{w.contact}</p>}
        </div>
        <select aria-label={`Move ${w.company}`} value={current} onChange={(e) => onMove(e.target.value)} className="h-6 shrink-0 rounded-md border bg-card px-1 text-[11px] text-muted-foreground">
          {SENTIMENT_COLUMNS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <Pill tone={sentimentTone(w.label)} className="capitalize">
          {w.label}
        </Pill>
        {w.confidence && <span className="text-[11px] text-muted-foreground">{w.confidence}</span>}
        {w.tone && <span className="text-[11px] text-muted-foreground">· tone {w.tone}</span>}
      </div>
      {w.reason && <p className="mt-1.5 leading-snug">{w.reason}</p>}
      {w.ask && (
        <p className="mt-1 text-muted-foreground">
          <b className="font-medium text-foreground">Ask:</b> {w.ask}
        </p>
      )}
      <p className="mt-1 text-[11px] text-muted-foreground">
        Last message {w.lastDate || 'unknown'}
        {w.window ? ` · window ${w.window}` : ''}
      </p>
      <WaMetricsBlock m={w.metrics} />
    </article>
  )
}

function WaMetricsBlock({ m }: { m: WaMetrics }) {
  const d = (x: unknown) => (x === null || x === undefined || x === '' ? '·' : String(x))
  const pc = (x: unknown) => (x === null || x === undefined ? '·' : `${x}%`)
  const mn = (x: unknown) => (x === null || x === undefined ? '·' : `${x} min`)
  const P = m.predictors ?? {}
  const complaints = Array.isArray(m.complaints) ? m.complaints : []
  return (
    <div className="mt-2 flex flex-col gap-0.5 border-t pt-2 text-[11px] text-muted-foreground">
      <b className="font-medium text-foreground">
        {m.healthScore10 != null ? `Health ${m.healthScore10}/10 · Churn risk 60d ${d(m.churnRisk60d)}` : `Conversion ${m.conversionScore10 == null ? '·' : `${m.conversionScore10}/10`}`}
      </b>
      <span>
        Proactive {pc(m.proactivePct)} · Reactive {pc(m.reactivePct)}
      </span>
      <span>
        Pending: us {pc(m.pendingFromUsPct)} · customer {pc(m.pendingFromCustomerPct)}
      </span>
      <span>
        Avg response: us {mn(m.respTimeUsMin)} · customer {mn(m.respTimeCustomerMin)}
      </span>
      <span>
        Momentum {d(m.momentum)} (conf {d(m.momentumConf)})
      </span>
      <span>Next: {d(m.nextAction)}</span>
      <span>
        Owner {d(m.nextOwner)} · conf {d(m.nextActionConf)}
      </span>
      {complaints.length > 0 && (
        <div className="mt-1">
          <b className="font-medium text-foreground">Open complaints</b> (P open)
          {complaints.map((c, i) => (
            <div key={i}>
              {c.date}: {c.text} <b className="font-medium">{String(c.pOpen)}</b>
            </div>
          ))}
        </div>
      )}
      {Object.keys(P).length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer">Predictors</summary>
          {Object.entries(P).map(([k, v]) => (
            <div key={k}>
              {k}: {d(v)}
            </div>
          ))}
        </details>
      )}
      {m.nMessages ? <i className="mt-0.5">Indicative: {m.nMessages} messages</i> : null}
    </div>
  )
}

/* ---------------- Stage guide ---------------- */

export function StagesView() {
  return (
    <div className="flex flex-col gap-5">
      <GtmTitle title="Stage guide" description={APPENDIX.intro} />
      <Card description={`${APPENDIX.note} ${APPENDIX.legacy}`}>
        <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {APPENDIX.rows.map((r, i) => (
            <li key={r[0]} className="flex flex-col gap-2 rounded-xl border p-4">
              <div className="flex items-center gap-2">
                <span className="flex size-6 items-center justify-center rounded-full bg-primary-soft font-mono text-xs font-medium text-accent-foreground">{i + 1}</span>
                <h2 className="text-[14px] font-semibold">{r[0]}</h2>
              </div>
              <p className="text-[13px]">{r[1]}</p>
              <dl className="flex flex-col gap-1.5 text-[12.5px]">
                <div>
                  <dt className="text-muted-foreground">How a lead gets here</dt>
                  <dd>{r[2]}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">What moves it on</dt>
                  <dd>{r[3]}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Example</dt>
                  <dd className="text-muted-foreground italic">{r[4]}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      </Card>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Likely path">
          <T head={['Code', 'What it means']}>
            {PATHS.map((p) => (
              <tr key={p}>
                <td className="font-semibold">{p}</td>
                <td>{PATH_DESC[p]}</td>
              </tr>
            ))}
            <tr>
              <td className="font-semibold">Blank</td>
              <td>Not decided yet</td>
            </tr>
          </T>
        </Card>
        <Card title="Stuck reason" description={APPENDIX.stuckIntro}>
          <T head={['Stuck reason', 'What it means']}>
            {APPENDIX.stuck.map((r) => (
              <tr key={r[0]}>
                <td className="font-semibold whitespace-nowrap">{r[0]}</td>
                <td>{r[1]}</td>
              </tr>
            ))}
          </T>
        </Card>
      </div>
    </div>
  )
}
