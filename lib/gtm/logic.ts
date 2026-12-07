// Shadow GTM: pure helpers (filters, funnel maths, edit diffs). Browser-safe and unit tested.
// Behaviour matches the Restaurant Neo CRM page so both screens count the same leads.
import { BUCKETS, COLUMN_TO_STATUS, DEFAULT_REFERRAL_RATE, STAGES, STATUS_TO_BUCKET } from './constants'
import type { CrmData, Lead, LeadUpdates, Partner, TimelineEntry } from './types'

export type BoardMode = 'stage' | 'bucket'
export type FunnelFilter = '' | 'SMB' | 'Enterprise'

export type LeadFilters = {
  q: string
  stage: string
  referrer: string // '' any, 'none' direct, else partner name
  area: string
  overdueOnly: boolean
  stuck: string // '' any, 'any' has a reason, else the reason
  path: string // '' any, 'none' blank, else the code
  owner: string // '' all, '__none' unassigned, else lower-case owner name
  funnel: FunnelFilter
}

export const EMPTY_FILTERS: LeadFilters = { q: '', stage: '', referrer: '', area: '', overdueOnly: false, stuck: '', path: '', owner: '', funnel: '' }

/** Today in IST as YYYY-MM-DD. */
export function todayIst(now: number = Date.now()): string {
  return new Date(now + 5.5 * 3600e3).toISOString().slice(0, 10)
}

const INACTIVE = new Set(['Follow up', 'Parked', 'Discard'])
export const isActive = (l: Pick<Lead, 'status'>): boolean => !INACTIVE.has(l.status)

export function isOverdue(l: Pick<Lead, 'eta' | 'status'>, today: string): boolean {
  return !!(l.eta && l.eta < today && l.status !== 'Parked' && l.status !== 'Discard')
}

/** Active leads must have a next step and a next-step date. Returns what is missing, or null. */
export function missingNext(l: Pick<Lead, 'status' | 'nextStep' | 'eta'>): string | null {
  if (!isActive(l)) return null
  const noStep = !String(l.nextStep ?? '').trim()
  const noDate = !l.eta
  if (!noStep && !noDate) return null
  return [noStep && 'next step', noDate && 'next-step date'].filter(Boolean).join(' + ')
}

export const ownerKey = (l: Pick<Lead, 'owner'>): string => String(l.owner ?? '').trim().toLowerCase()

/** Stage columns: the fixed stages plus any legacy stage found on a lead, placed before Demo conducted. */
export function stageColumns(leads: readonly Lead[]): string[] {
  const cols: string[] = [...STAGES]
  for (const l of leads) {
    if (l.stage && !cols.includes(l.stage)) cols.splice(cols.indexOf('Demo conducted'), 0, l.stage)
  }
  return cols
}

export function boardColumns(mode: BoardMode, leads: readonly Lead[]): string[] {
  return mode === 'bucket' ? [...BUCKETS] : stageColumns(leads)
}

export const columnOf = (l: Lead, mode: BoardMode): string => (mode === 'bucket' ? l.bucket : l.stage)

export function filterLeads(leads: readonly Lead[], f: LeadFilters, today: string): Lead[] {
  const q = f.q.trim().toLowerCase()
  return leads.filter((l) => {
    if (f.funnel && (l.funnel || 'SMB') !== f.funnel) return false
    if (q && ![l.brand, l.contact, l.nextStep, l.pendingWith].join(' ').toLowerCase().includes(q)) return false
    if (f.stage && l.stage !== f.stage) return false
    if (f.referrer && (f.referrer === 'none' ? !!l.referrer : l.referrer !== f.referrer)) return false
    if (f.area && !l.areas.includes(f.area)) return false
    if (f.overdueOnly && !isOverdue(l, today)) return false
    if (f.path && (f.path === 'none' ? !!l.likelyPath : l.likelyPath !== f.path)) return false
    if (f.stuck && (f.stuck === 'any' ? !l.stuckReason : l.stuckReason !== f.stuck)) return false
    if (f.owner && (f.owner === '__none' ? !!ownerKey(l) : ownerKey(l) !== f.owner)) return false
    return true
  })
}

/** Owner choices: Raghav and Gagan first, then the rest A to Z, then Unassigned. value is lower case. */
export function ownerOptions(leads: readonly Lead[]): { value: string; label: string }[] {
  const seen = new Map<string, string>()
  for (const l of leads) {
    const o = String(l.owner ?? '').trim()
    if (o && !seen.has(o.toLowerCase())) seen.set(o.toLowerCase(), o)
  }
  const keys = [...seen.keys()].sort((a, b) => a.localeCompare(b))
  for (const pin of ['gagan', 'raghav']) {
    const i = keys.indexOf(pin)
    if (i > -1) {
      keys.splice(i, 1)
      keys.unshift(pin)
    }
  }
  return [{ value: '', label: 'All owners' }, ...keys.map((k) => ({ value: k, label: seen.get(k)! })), { value: '__none', label: 'Unassigned' }]
}

export function areaOptions(leads: readonly Lead[]): string[] {
  return [...new Set(leads.flatMap((l) => l.areas))].filter(Boolean).sort()
}

export function pathCounts(leads: readonly Lead[]): Record<string, number> {
  const c: Record<string, number> = {}
  for (const l of leads) {
    const k = l.likelyPath || 'blank'
    c[k] = (c[k] ?? 0) + 1
  }
  return c
}

export type FunnelRow = { column: string; count: number; reached: number; conversion: number | null }
export type FunnelStats = { total: number; active: number; hot: number; parked: number; overdue: Lead[]; rows: FunnelRow[] }

/** Current-state funnel. "Reached" = leads at that column or further, parked excluded. Stage history is not in the Sheet. */
export function funnelStats(leads: readonly Lead[], columns: readonly string[], mode: BoardMode, today: string): FunnelStats {
  const col = (l: Lead) => columnOf(l, mode)
  const count = (c: string) => leads.filter((l) => col(l) === c).length
  const flow = columns.filter((c) => c !== 'Parked')
  const reached = (i: number) => leads.filter((l) => col(l) !== 'Parked' && columns.indexOf(col(l)) >= columns.indexOf(flow[i])).length
  const rows: FunnelRow[] = flow.map((c, i) => {
    const r = reached(i)
    const prev = i ? reached(i - 1) : 0
    return { column: c, count: count(c), reached: r, conversion: i && prev ? Math.round((r / prev) * 100) : null }
  })
  return {
    total: leads.length,
    active: leads.filter((l) => col(l) !== 'Parked').length,
    hot: leads.filter((l) => l.verdict === 'Hot').length,
    parked: count('Parked'),
    overdue: leads.filter((l) => isOverdue(l, today)).sort((a, b) => ((a.eta ?? '') < (b.eta ?? '') ? -1 : 1)),
    rows,
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** ISO date to the Sheet's ETA text, e.g. 2026-12-04 -> 4-Dec-26. Empty stays empty. */
export function formatEta(iso: string | null | undefined): string {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return ''
  return `${d}-${MONTHS[m - 1]}-${String(y).slice(2)}`
}

export function expansionStars(l: Pick<Lead, 'expansionStars' | 'franchise'>): { stars: string; franchise: boolean } | null {
  const v = String(l.expansionStars ?? '').trim()
  if (!v && !l.franchise) return null
  const stars = ({ '3': '★★★', '2': '★★', '1': '★' } as Record<string, string>)[v] ?? 'unclear'
  return { stars, franchise: /^(yes|mixed)$/i.test(String(l.franchise ?? '')) }
}

/** The fields the edit form shows. eta is ISO (YYYY-MM-DD) or ''. */
export type LeadForm = { status: string; contact: string; software: string; nextStep: string; pendingWith: string; eta: string }

export function formFromLead(l: Lead): LeadForm {
  return {
    status: l.status,
    contact: l.contact ?? '',
    software: l.software ?? '',
    nextStep: l.nextStep ?? '',
    pendingWith: l.pendingWith ?? '',
    eta: l.eta ?? '',
  }
}

/** Only what changed, in Sheet column names, plus the log line Raghav's app writes for the same edit. */
export function editDiff(l: Lead, form: LeadForm): { updates: LeadUpdates; etaIso: string | null | undefined; log: string } {
  const updates: LeadUpdates = {}
  const logs: string[] = []
  const f = {
    status: form.status,
    contact: form.contact.trim(),
    software: form.software.trim(),
    nextStep: form.nextStep.trim(),
    pendingWith: form.pendingWith.trim(),
    eta: form.eta,
  }
  if (f.status !== l.status) {
    updates.Status = f.status
    logs.push(`Moved ${l.status} → ${f.status} (Shadow GTM)`)
  }
  if (f.contact !== (l.contact ?? '')) updates['Person we met'] = f.contact
  if (f.software !== (l.software ?? '')) updates['Accounting software and POS'] = f.software
  if (f.nextStep !== (l.nextStep ?? '')) updates['Next step'] = f.nextStep
  if (f.pendingWith !== (l.pendingWith ?? '')) updates['Pending with'] = f.pendingWith
  let etaIso: string | null | undefined
  if (f.eta !== (l.eta ?? '')) {
    updates.ETA = formatEta(f.eta)
    etaIso = f.eta || null
  }
  if (updates['Next step'] || updates.ETA !== undefined) logs.push(`Next step updated${updates.ETA ? ` (ETA ${updates.ETA})` : ''}`)
  return { updates, etaIso, log: logs.join('; ') }
}

/**
 * A drag to another column: the new Status, or null when there is nothing to do. Any card may move to any column
 * (Mrinal, 7 Dec 2026: no blocking rules on the Kanban; "Pilot, but ONBOARDED is not logged" stays as a reminder only).
 */
export function dropStatus(l: Lead, column: string, mode: BoardMode): { status: string } | null {
  if (columnOf(l, mode) === column) return null
  const status = COLUMN_TO_STATUS[column]
  if (!status) return null
  if (status === l.status) return null
  return { status }
}

const ONBOARDED = /\bonboarded\b/i
const NOT_ONBOARDED = /\bnot\s+(?:yet\s+)?(?:been\s+)?onboarded\b|\bto be onboarded\b|\bun-?onboarded\b|\brevers/i
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A note that logs ONBOARDED (data access given): has "onboarded", and not "not onboarded", "to be onboarded" etc. */
export function saysOnboarded(text: string): boolean {
  return ONBOARDED.test(text) && !NOT_ONBOARDED.test(text)
}

/** The lead as it will look once the save lands (shown straight away, rolled back if the save fails). */
export function applyUpdate(l: Lead, updates: LeadUpdates, etaIso: string | null | undefined, line: string, today: string, who: string): Lead {
  const next: Lead = { ...l, timeline: l.timeline.map((e) => ({ ...e, items: [...e.items] })) }
  if (updates.Status) {
    next.status = updates.Status
    next.stage = updates.Status
    next.bucket = STATUS_TO_BUCKET[updates.Status] ?? next.bucket
    next.bucketReason = `Moved to ${updates.Status} in Shadow GTM (a manual move overrides Jev).`
    next.bucketConf = 1
  }
  if ('Next step' in updates) next.nextStep = updates['Next step']
  if ('Pending with' in updates) next.pendingWith = updates['Pending with']
  if ('ETA' in updates) {
    next.etaRaw = updates.ETA
    next.eta = etaIso ?? null
  }
  if ('Person we met' in updates) next.contact = updates['Person we met']
  if ('Accounting software and POS' in updates) next.software = updates['Accounting software and POS']
  if (line) {
    // `today` is the note's day: today, or an earlier day for a call or meeting noted later. Keep newest first.
    let entry = next.timeline.find((e) => e.date === today)
    if (!entry) {
      entry = { date: today, who: [who], channels: ['Shadow GTM'], items: [], next: [] } satisfies TimelineEntry
      const at = next.timeline.findIndex((e) => !e.date || e.date < today)
      next.timeline.splice(at === -1 ? next.timeline.length : at, 0, entry)
    }
    entry.items.unshift({ text: line, time: '', source: 'Shadow GTM' })
    if (entry === next.timeline[0]) entry.next = [next.nextStep ?? ''].filter(Boolean)
    // A note logging ONBOARDED counts at once, so the card can move to Pilot without a page refresh.
    if (!next.onboarded && saysOnboarded(line)) {
      const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(today)
      next.onboarded = m ? `${Number(m[2])} ${MON[Number(m[1]) - 1]}` : 'Yes'
    }
  }
  return next
}

export type PartnerSummary = { leads: Lead[]; earned: Lead[]; pending: Lead[]; no: Lead[]; owed: number }

/** Leads a channel partner brought in, and what is owed (earned = "Owed..." in counts-for-fee). */
export function partnerSummary(p: Partner, leads: readonly Lead[]): PartnerSummary {
  const first = (p.name || '').split(' ')[0]
  const re = first ? new RegExp(first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null
  const mine = leads.filter((l) => l.referrer === p.name || (re ? re.test(l.referredBy ?? '') : false))
  const cf = (l: Lead) => String(l.countsForFee ?? '')
  const earned = mine.filter((l) => /^owed/i.test(cf(l)))
  const no = mine.filter((l) => /^no\b/i.test(cf(l)))
  const pending = mine.filter((l) => !/^owed/i.test(cf(l)) && !/^no\b/i.test(cf(l)))
  return { leads: mine, earned, pending, no, owed: earned.length * (p.rate || DEFAULT_REFERRAL_RATE) }
}

export const rupees = (n: number | undefined): string => `Rs ${Number(n ?? 0).toLocaleString('en-IN')}`

const str = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v))
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
const obj = <T extends object>(v: unknown, fallback: T): T => (v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : fallback)

/** Fill the arrays and objects the screens rely on. Unknown extra fields pass through. */
export function normaliseCrmData(raw: unknown): CrmData {
  const d = obj<Record<string, unknown>>(raw, {})
  const leads = arr<Record<string, unknown>>(d.leads)
    .filter((l) => l && typeof l === 'object' && Number.isFinite(Number(l.row)))
    .map((l) => {
      const status = str(l.status) ?? ''
      return {
        ...l,
        row: Number(l.row),
        brand: str(l.brand) ?? '(no name)',
        status,
        stage: str(l.stage) ?? status,
        bucket: str(l.bucket) ?? STATUS_TO_BUCKET[status] ?? 'TOFU',
        bucketConf: Number(l.bucketConf ?? 0) || 0,
        bucketReason: str(l.bucketReason) ?? '',
        score: Number(l.score ?? 0) || 0,
        verdict: str(l.verdict) ?? 'Cold',
        confidence: str(l.confidence) ?? '',
        scoreParts: obj<Record<string, number | string>>(l.scoreParts, {}),
        eta: typeof l.eta === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(l.eta) ? l.eta : null,
        areas: arr<string>(l.areas).map(String),
        sentiment: { label: '', confidence: '', reason: '', lastDate: '', ...obj<Record<string, string>>(l.sentiment, {}) },
        timeline: arr<Record<string, unknown>>(l.timeline).map((e) => ({
          date: str(e.date) ?? null,
          who: arr<string>(e.who),
          channels: arr<string>(e.channels),
          items: arr<{ text: string; time: string; source: string }>(e.items),
          next: arr<string>(e.next),
        })),
        history: arr<string>(l.history).map(String),
      } as Lead
    })
  return {
    leads,
    partners: arr<Record<string, unknown>>(d.partners).map((p) => ({ ...p, name: str(p.name) ?? '', referralList: arr(p.referralList), flags: arr<string>(p.flags) }) as Partner),
    nonRestaurant: arr<Record<string, unknown>>(d.nonRestaurant).map((n) => ({ ...n, firm: str(n.firm) ?? '' }) as CrmData['nonRestaurant'][number]),
    waSentiment: arr<Record<string, unknown>>(d.waSentiment).map(
      (w, i) => ({ ...w, id: str(w.id) ?? `wa-${i}`, company: str(w.company) ?? '', label: str(w.label) ?? 'pending read', metrics: obj(w.metrics, {}) }) as CrmData['waSentiment'][number],
    ),
    social: arr<Record<string, unknown>>(d.social).map((s) => ({ ...s, brand: str(s.brand) ?? '' }) as CrmData['social'][number]),
    live: d.live === true,
    liveError: str(d.liveError),
    snapshot: str(d.snapshot) ?? new Date().toISOString(),
  }
}
