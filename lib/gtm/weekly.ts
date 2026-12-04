// Shadow GTM Weekly: counts demos, pilots, meetings (intent verified) and new leads per Monday to Sunday week (IST),
// from each lead's history (Sheet column N, newest first). A TypeScript port of the Restaurant Neo CRM's weekly.js,
// so both screens give the same numbers. Pure and browser-safe; the Excel writer has no dependencies.
import type { CrmData } from './types'

export const WEEK1 = '2026-09-21' // Monday of Week 1 (Week 6 = 26 Oct, Week 7 = 2 Nov, Week 8 = 9 Nov, Week 9 = 16 Nov)
const SHOW_THROUGH = 9 // always show at least through Week 9
const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export type EventType = 'lead' | 'iv' | 'demo' | 'pilot'
export const TYPE_LABEL: Record<EventType, string> = { lead: 'New lead', iv: 'Meeting / intent verified', demo: 'Demo conducted', pilot: 'Pilot started' }

/** Targets that are written down somewhere. Everything else stays blank (editable on the page). */
export const TARGETS: Record<number, { onb?: number; demo?: number; src: string }> = {
  6: { onb: 6, src: 'Week 6 summary: "onboarded 3 against a target of 6"' },
  7: { onb: 6, src: 'COS briefs 5-6 Nov: "1/6 onboarded"' },
  8: { onb: 3, demo: 6, src: "Raghav's Week 8 update (relayed 14 Nov): goal 3 onboardings, 6 recon demos" },
}
const MONTH_TARGETS: Record<string, { pilot: number; src: string }> = {
  '2026-10': { pilot: 5, src: "Pei's October target (Week 6 summary)" },
  '2026-11': { pilot: 10, src: "Pei's November target: 10 pilots (Week 6 summary)" },
}

/** Hand-checked events, each citing the dated note it comes from. [brandKeyPrefix, type, date, note, repeat?, ignore?] */
type LedgerRow = [string, 'iv' | 'demo' | 'pilot', string | null, string, boolean?, boolean?]
export const LEDGER: LedgerRow[] = [
  ['khichditales', 'demo', '2026-10-13', '13 Oct note: 3 PM demo call with Harshendar (CTO); hit tech issues'],
  ['shakeitoff', 'demo', '2026-10-14', '14 Oct note: Demo done with Nishant, moving to pilot'],
  ['koriken', 'demo', '2026-10-14', '14 Oct note: met CFO Harshith, moving to pilot; stage was Demo by 17 Oct remap (approx date)'],
  ['rollsmania', 'demo', '2026-10-16', '16 Oct note: Demo done with Ketaki + finance'],
  ['aubree', 'demo', '2026-10-22', '22 Oct note: 4 PM demo with R. Raja'],
  ['waffleco', 'demo', '2026-10-24', '24 Oct note: Demo held ~5:00-5:50 PM with Prashant (IT Head)'],
  ['maizemalt', 'demo', '2026-10-26', '26 Oct note: Raghav demoed Neo with Rakshit'],
  ['mumbaipavco', 'demo', '2026-10-27', '27 Oct note: Stage moved to Demo completed (demo done 1 PM)'],
  ['hyderabadibiryanihouse', 'demo', '2026-10-29', '29 Oct note: demo conducted with owner (Demo scheduled -> Demo completed)'],
  ['amoregelato', 'demo', '2026-11-02', '2 Nov note: Demo done 6 PM with Shiva'],
  ['imperio', 'demo', '2026-11-04', '4 Nov note: Product demo meeting with Ramesh, moved to Demo completed'],
  ['chinita', 'demo', '2026-11-11', '11 Nov note (Gagan): recon demo with Sameer done; stage corrected to Demo completed 14 Nov'],
  ['thefiltercoffee', 'demo', '2026-11-12', '12 Nov note: call with Preeti (Raghav, Gagan, Vishesh); stage corrected to Demo completed 14 Nov'],
  ['biryanizone', 'demo', '2026-11-12', '12 Nov note: meeting with Harsha (finance), did the AIA demo. 15 Nov: Raghav says count only once, on 12 Nov'],
  ['shakeitoff', 'pilot', '2026-10-21', '21 Oct note: Moved to Pilot, 60-day free trial (PetPooja access). 15 Oct "onboarded" was reversed 20 Oct'],
  ['aubree', 'pilot', '2026-10-23', "23 Oct note: we now have access to all of Aubree's data; CRM log 23 Oct Pilot"],
  ['rollsmania', 'pilot', '2026-10-29', '29 Oct note: Onboarded; CRM log 29 Oct Rolls Mania -> Pilot'],
  ['amoregelato', 'pilot', '2026-11-04', '4 Nov note: Onboarded per Raghav; moved to Pilot'],
  ['hyderabadibiryanihouse', 'pilot', '2026-11-14', '14 Nov note: stage corrected to Pilot per Raghav (date = when set in CRM)'],
  ['southinn', 'pilot', '2026-11-14', '14 Nov note: stage corrected to Pilot per Raghav (date = when set in CRM)'],
  ['brikoven', 'iv', '2026-10-24', '24 Oct note: Stage Introduction -> Intent verified'],
  ['aahospitality', 'iv', '2026-10-24', '24 Oct note: Stage Introduction -> Intent verified'],
  ['erodeamman', 'iv', '2026-10-24', '24 Oct note: Stage Introduction -> Intent verified'],
  ['mumbaipavco', 'iv', '2026-10-24', '24 Oct note: Stage Introduction -> Intent verified'],
  ['polarbear', 'iv', '2026-10-29', '29 Oct note: Stage Follow up -> Intent verified (SAP)'],
  ['rotiwala', 'iv', '2026-11-04', '4 Nov note: Stage moved to Intent verified'],
  ['onesta', 'iv', '2026-11-04', '4 Nov: spoke to Awdhesh; CRM log 4 Nov set Intent verified'],
  ['babaitiffins', 'iv', '2026-11-13', '13 Nov note: Moved Follow up -> Intent verified (CRM app)'],
  ['southinn', 'iv', '2026-11-13', '13 Nov note: Moved Follow up -> Intent verified (CRM app)'],
  ['thefiltercoffee', 'demo', '2026-11-17', '[Recon] 17 Nov note: settlement-flow demo with Ritika and finance team (second demo, after 12 Nov call)', true],
  ['californiaburrito', 'demo', '2026-11-18', '[Recon] 18 Nov note: in-person demo with Madhav; stage Demo conducted'],
  ['namaste', 'demo', '2026-11-19', '[Recon] 19 Nov note: demo held with Aditi (screen-share failed, part done; redo planned 23/24 Nov)'],
  ['bakershome', 'demo', '2026-11-19', '[VA] 19 Nov note: Gagan met Dinesh in person; stage Demo conducted. Raghav 20 Nov: starts end Nov / 1st week Dec at Rs 10-12k/mo'],
  ['chinita', 'demo', '2026-11-17', '[Recon] 17 Nov: call with their external CA, recon demo counted per Raghav 20 Nov (second demo, after 11 Nov)', true],
  ['rareside', 'demo', '2026-11-17', '[VA] 17 Nov demo, counted per Raghav 20 Nov: starts Jan at Rs 20k/mo'],
  ['supercorn', 'demo', '2026-11-18', '[VA] 18 Nov 1hr call/demo, counted per Raghav 20 Nov: starts mid Dec at Rs 20k/mo'],
  ['odishavillage', 'demo', '2026-11-17', '[VA] 17 Nov demo, counted per Raghav 20 Nov: starts mid Dec at Rs 10-15k/mo'],
  ['nammaveedu', 'demo', null, '20 Nov: Parked (Zoho), no demo held', false, true],
  ['chianti', 'demo', null, '11 Nov stage flips (Parked <-> Demo completed) were CRM-app moves, no demo happened (note: Not interested 5 Nov)', false, true],
  ['shivsagarsignature', 'demo', null, '15 Nov: Raghav says no demo held', false, true],
  ['chatpata', 'demo', null, '15 Nov: Raghav says no demo held', false, true],
  ['1111indculinarium', 'demo', null, '15 Nov: Raghav says no demo held', false, true],
]
/** Lead entry-date overrides for rows whose first dated note is not their CRM entry date. */
const LEAD_DATE: Record<string, string> = { tronicrolls: '2026-11-15', storycoffeehouse: '2026-11-15' }

export const LOGIC = [
  'How weeks are counted: Monday to Sunday, IST. Week 1 = Mon 21 Sep 2026, so Week 6 = 26 Oct, Week 7 = 2 Nov, Week 8 = 9 Nov (same numbering as the daily updates).',
  'Each event is counted in the week of its date of stage change or dated note in the CRM history (Sheet column N). Nothing is guessed: an event with no date goes to the Undated row.',
  "New leads = week of the first dated entry in a lead's history (or its first-met date). This is the CRM entry date, not necessarily the day it was first contacted.",
  'Meeting / intent verified = first time a lead reached Intent verified, or a later step (a demo or pilot implies the meeting happened by then).',
  'Demo conducted = a demo held, i.e. Raghav connected the lead with his VA team on a call or meeting (or demoed it himself in October). A second demo for the same brand is counted and marked repeat.',
  'Pilot started = Pilot stage (data access given or free trial started). Where Raghav corrected the stage in the CRM on 14 Nov (Hyderabadi Biryani House, South Inn) the date is the correction date.',
  'The Week 6 update counted 3 onboardings (Shake It Off 21 Oct, Aubree 23 Oct, Rolls Mania 29 Oct). By date of stage change only Rolls Mania falls in Week 6; the other two fall in Week 5.',
  'Dates for older events come from hand-checked notes (listed per brand with the note they come from); new stage changes made in the CRM are picked up automatically.',
  "Targets shown are only those written down (Week 6, 7 and 8 updates; Pei's Oct and Nov pilot targets). Blank = no target on record; the boxes on the page are editable and kept in your browser.",
]

export const brandKey = (s: string | undefined): string => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
const pad = (n: number) => (n < 10 ? '0' + n : '' + n)

/** "14 Oct", "14-Oct-26", "Tue, 14 Oct 2026" -> 2026-10-14. The year defaults to 2026. */
export function parseNoteDate(s: string | undefined): string | null {
  const m = String(s ?? '')
    .trim()
    .match(/^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*(?:[-\s,]+(\d{4}|\d{2})(?![\d:]))?/i)
  if (!m) return null
  const mo = MON[m[2].toLowerCase()]
  if (!mo) return null
  let y = m[3] ? +m[3] : 2026
  if (y < 100) y += 2000
  const d = +m[1]
  if (d < 1 || d > 31) return null
  return `${y}-${pad(mo)}-${pad(d)}`
}

const ms = (iso: string) => {
  const p = iso.split('-')
  return Date.UTC(+p[0], +p[1] - 1, +p[2])
}
export const weekNo = (iso: string): number => Math.floor((ms(iso) - ms(WEEK1)) / (7 * 864e5)) + 1
const addDays = (iso: string, n: number) => {
  const t = new Date(ms(iso) + n * 864e5)
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}
export const fmtShort = (iso: string): string => {
  const p = iso.split('-')
  return `${+p[2]} ${MN[+p[1] - 1]}`
}
export function weekRange(n: number): { start: string; end: string; label: string } {
  const s = addDays(WEEK1, (n - 1) * 7)
  const e = addDays(s, 6)
  return { start: s, end: e, label: `${fmtShort(s)} to ${fmtShort(e)}` }
}

const LV: Record<string, 'iv' | 'demo' | 'pilot'> = { 'intent verified': 'iv', 'demo completed': 'demo', 'demo conducted': 'demo', 'demo done': 'demo', pilot: 'pilot' }

function segments(history: readonly string[]): string[] {
  const out: string[] = []
  for (const h of history) for (const s of String(h).split(/\s\|\s/)) if (s.trim()) out.push(s.trim())
  return out
}

/** A stage-change note's type, or null. Remaps and "not counted" notes never count. */
export function stageHit(seg: string): 'iv' | 'demo' | 'pilot' | null {
  if (/remapp|renamed|stays|not onboarded|not counted/i.test(seg)) return null
  const res = [
    /(?:→|->)\s*(Intent verified|Demo completed|Demo conducted|Demo done|Pilot)\b/i,
    /\b(?:stage|status)\b[^.:;]*?\bto\s+(Intent verified|Demo completed|Demo conducted|Pilot)\b/i,
    /\bmoved to (Pilot|Demo completed|Demo conducted|Intent verified)\b/i,
  ]
  for (const r of res) {
    const m = seg.match(r)
    if (m) return LV[m[1].toLowerCase()]
  }
  return null
}

export type WeeklyEvent = { type: EventType; brand: string; row: number; stage: string; owner: string; date: string | null; basis: string; repeat?: boolean }
export type Week = {
  n: number
  start: string | null
  end: string
  label: string
  current: boolean
  future: boolean
  events: Record<EventType, WeeklyEvent[]>
  count: Record<EventType, number>
  cum: Record<EventType, number>
  wow: Record<EventType, number | null>
  tgt: { onb: number | null; demo: number | null; src: string }
}
export type Month = { key: string; label: string; count: Record<EventType, number>; pilots: string[]; tgtPilot: number | null; src: string }
export type WeeklyReport = { weeks: Week[]; undated: WeeklyEvent[]; months: Month[]; cur: number; today: string; leadCount: number; events: WeeklyEvent[] }

const TYPES: EventType[] = ['lead', 'iv', 'demo', 'pilot']
const zero = (): Record<EventType, number> => ({ lead: 0, iv: 0, demo: 0, pilot: 0 })

type Dated = { date: string; basis: string; repeat?: boolean }

export function computeWeekly(data: Pick<CrmData, 'leads'>, today: string): WeeklyReport {
  const cur = Math.max(1, weekNo(today))
  const ledger: Record<string, { type: 'iv' | 'demo' | 'pilot'; date: string; note: string; repeat: boolean }[]> = {}
  const ignore: [string, string][] = []
  for (const e of LEDGER) {
    if (e[5]) {
      ignore.push([e[0], e[1]])
      continue
    }
    ;(ledger[e[0]] ??= []).push({ type: e[1], date: e[2]!, note: e[3], repeat: !!e[4] })
  }
  const ledgerFor = (key: string) => Object.keys(ledger).filter((p) => key.startsWith(p)).flatMap((p) => ledger[p])
  const ignored = (key: string, type: string) => ignore.some(([p, t]) => key.startsWith(p) && t === type)

  const events: WeeklyEvent[] = []
  const undated: WeeklyEvent[] = []
  for (const l of data.leads) {
    const key = brandKey(l.brand)
    const base = { brand: l.brand, row: l.row, stage: l.stage || l.status || '', owner: String(l.owner ?? '').trim() }
    const segs = segments(l.history ?? [])
    let dates = segs.map(parseNoteDate).filter((d): d is string => !!d)
    const fm = l.firstMet ? parseNoteDate(l.firstMet) : null
    if (fm) dates.push(fm)
    dates.sort()
    if (LEAD_DATE[key]) dates = [LEAD_DATE[key]]
    if (dates.length) events.push({ type: 'lead', date: dates[0], basis: `First dated entry in the CRM history (${fmtShort(dates[0])})`, ...base })
    else undated.push({ type: 'lead', date: null, basis: 'No dated entry in history', ...base })

    const auto: Record<'iv' | 'demo' | 'pilot', Dated[]> = { iv: [], demo: [], pilot: [] }
    for (const s of segs) {
      const d = parseNoteDate(s)
      if (!d) continue
      const t = stageHit(s)
      if (t && !ignored(key, t)) auto[t].push({ date: d, basis: `Stage-change note: ${s.slice(0, 110)}` })
    }
    for (const t of ['iv', 'demo', 'pilot'] as const) auto[t].sort((a, b) => (a.date < b.date ? -1 : 1))
    const mine: Record<'iv' | 'demo' | 'pilot', Dated[]> = { iv: [], demo: [], pilot: [] }
    for (const e of ledgerFor(key)) mine[e.type].push({ date: e.date, basis: e.note, repeat: e.repeat })

    // demo: ledger overrides, else earliest automatic. pilot: ledger, else latest automatic. iv: ledger, else earliest.
    const demos = mine.demo.length ? mine.demo : auto.demo.length ? [auto.demo[0]] : []
    const pilot = mine.pilot.length ? mine.pilot[0] : auto.pilot.length ? auto.pilot[auto.pilot.length - 1] : null
    let iv: Dated | null = mine.iv.length ? mine.iv[0] : auto.iv.length ? auto.iv[0] : null
    const cands: Dated[] = [...(iv ? [iv] : []), ...demos, ...(pilot ? [pilot] : [])].sort((a, b) => (a.date < b.date ? -1 : 1))
    if (cands.length) {
      // Reaching a later step implies the meeting happened by then.
      const first = cands[0]
      if (!iv || first.date < iv.date) iv = { date: first.date, basis: `Implied by this step: ${first.basis.replace(/^Stage-change note: /, '')}` }
    }
    if (iv) events.push({ type: 'iv', date: iv.date, basis: iv.basis, ...base })
    for (const d of demos) events.push({ type: 'demo', date: d.date, basis: d.basis, repeat: !!d.repeat, ...base })
    if (pilot) events.push({ type: 'pilot', date: pilot.date, basis: pilot.basis, ...base })

    const st = String(l.stage ?? '').toLowerCase()
    if (st === 'pilot' && !pilot) undated.push({ type: 'pilot', date: null, basis: 'Stage is Pilot now but no dated stage change in history', ...base })
    if (/^demo (completed|conducted)$/.test(st) && !demos.length) undated.push({ type: 'demo', date: null, basis: 'Stage is Demo completed now but no dated demo or stage change in history', ...base })
    if (st === 'intent verified' && !iv) undated.push({ type: 'iv', date: null, basis: 'Stage is Intent verified now but no dated stage change in history', ...base })
  }

  const last = Math.max(cur, SHOW_THROUGH)
  const weeks: Week[] = []
  for (let n = 0; n <= last; n++) {
    const r = n ? weekRange(n) : { start: null, end: addDays(WEEK1, -1), label: `Before ${fmtShort(WEEK1)}` }
    const t = TARGETS[n]
    weeks.push({
      n,
      ...r,
      current: n === cur,
      future: n > cur,
      events: { lead: [], iv: [], demo: [], pilot: [] },
      count: zero(),
      cum: zero(),
      wow: { lead: null, iv: null, demo: null, pilot: null },
      tgt: { onb: t?.onb ?? null, demo: t?.demo ?? null, src: t?.src ?? '' },
    })
  }
  for (const e of events) {
    const n = Math.max(0, weekNo(e.date!))
    if (n < weeks.length) weeks[n].events[e.type].push(e)
  }
  const cum = zero()
  weeks.forEach((w, i) => {
    for (const t of TYPES) {
      w.count[t] = w.events[t].length
      cum[t] += w.count[t]
      w.cum[t] = cum[t]
      w.wow[t] = i ? w.count[t] - weeks[i - 1].count[t] : null
    }
  })

  const byMonth: Record<string, Month> = {}
  for (const e of events) {
    const k = e.date!.slice(0, 7)
    const m = (byMonth[k] ??= { key: k, label: '', count: zero(), pilots: [], tgtPilot: null, src: '' })
    m.count[e.type]++
    if (e.type === 'pilot') m.pilots.push(e.brand)
  }
  const months = Object.keys(byMonth)
    .sort()
    .map((k) => {
      const m = byMonth[k]
      const p = k.split('-')
      return { ...m, label: `${MN[+p[1] - 1]} ${p[0]}`, tgtPilot: MONTH_TARGETS[k]?.pilot ?? null, src: MONTH_TARGETS[k]?.src ?? '' }
    })
  return { weeks, undated, months, cur, today, leadCount: data.leads.length, events }
}

export type TargetOverrides = Record<number, { onb?: string; demo?: string }>

export function targetFor(w: Week, k: 'onb' | 'demo', over: TargetOverrides): number | null {
  const o = over[w.n]?.[k]
  if (o !== undefined && o !== null && o !== '') return Number(o)
  return w.tgt[k]
}

export const shortBrand = (b: string): string => b.replace(/\s*\(.*$/, '')

/* ---------- Excel (xlsx) writer, no dependencies ---------- */

type Sheet = { name: string; rows: (string | number | null)[][]; widths: number[]; freezeCols?: number; boldRows?: number[]; header?: boolean }

export function buildSheets(R: WeeklyReport, over: TargetOverrides): Sheet[] {
  const wk = [...R.weeks].reverse()
  const head = ['Week', 'Dates (Mon to Sun, IST)', 'New leads added', 'Meetings / intent verified', 'Demos conducted', 'Pilots started', 'Pilot target', 'Pilots vs target', 'Demo target', 'Demos vs target', 'WoW new leads', 'WoW meetings', 'WoW demos', 'WoW pilots', 'Cumulative leads', 'Cumulative meetings / intent verified', 'Cumulative demos', 'Cumulative pilots', 'Brands: demos', 'Brands: pilots', 'Target source']
  const names = (a: WeeklyEvent[]) => a.map((e) => shortBrand(e.brand) + (e.repeat ? ' (repeat)' : '')).join(', ')
  const wow = (v: number | null) => (v == null ? '' : v)
  const rows: (string | number | null)[][] = [head]
  for (const w of wk) {
    const pt = targetFor(w, 'onb', over)
    const dt = targetFor(w, 'demo', over)
    rows.push([
      w.n ? `Week ${w.n}${w.current ? ' (in progress)' : w.future ? ' (upcoming)' : ''}` : 'Before Week 1',
      w.label, w.count.lead, w.count.iv, w.count.demo, w.count.pilot,
      pt ?? '', pt == null ? '' : w.count.pilot - pt, dt ?? '', dt == null ? '' : w.count.demo - dt,
      wow(w.wow.lead), wow(w.wow.iv), wow(w.wow.demo), wow(w.wow.pilot),
      w.cum.lead, w.cum.iv, w.cum.demo, w.cum.pilot, names(w.events.demo), names(w.events.pilot), w.tgt.src,
    ])
  }
  const U = zero()
  for (const e of R.undated) U[e.type]++
  rows.push(['Undated', 'Could not be dated (see Brands sheet)', U.lead, U.iv, U.demo, U.pilot, ...Array(15).fill('')])
  const tot = R.weeks.reduce((a, w) => [a[0] + w.count.lead, a[1] + w.count.iv, a[2] + w.count.demo, a[3] + w.count.pilot], [0, 0, 0, 0])
  rows.push(['Total', 'All weeks', tot[0] + U.lead, tot[1] + U.iv, tot[2] + U.demo, tot[3] + U.pilot, ...Array(15).fill('')])
  const s1: Sheet = { name: 'Weekly', rows, widths: [16, 20, 10, 13, 10, 10, 9, 10, 9, 10, 9, 9, 9, 9, 11, 14, 11, 11, 44, 34, 46], freezeCols: 2, boldRows: [rows.length - 1] }

  const order: Record<EventType, number> = { lead: 0, iv: 1, demo: 2, pilot: 3 }
  const b: (string | number | null)[][] = [['Week', 'Week dates', 'Metric', 'Brand', 'Event date', 'Stage now', 'Owner', 'Basis (note it was counted from)']]
  const all = [...R.events].sort((a, c) => (a.date! < c.date! ? 1 : a.date! > c.date! ? -1 : 0) || order[a.type] - order[c.type] || (a.brand < c.brand ? -1 : 1))
  for (const e of all) {
    const n = Math.max(0, weekNo(e.date!))
    b.push([n ? `Week ${n}` : 'Before Week 1', n ? weekRange(n).label : '', TYPE_LABEL[e.type] + (e.repeat ? ' (repeat)' : ''), e.brand, e.date, e.stage, e.owner, e.basis])
  }
  for (const e of R.undated) b.push(['Undated', '', TYPE_LABEL[e.type], e.brand, '', e.stage, e.owner, e.basis])
  const s2: Sheet = { name: 'Brands', rows: b, widths: [14, 18, 24, 38, 12, 18, 10, 90] }

  const m: (string | number | null)[][] = [['Month', 'New leads', 'Meetings / intent verified', 'Demos', 'Pilots started', 'Pilot target', 'Pilots vs target', 'Pilot brands', 'Target source']]
  for (const k of R.months) {
    m.push([k.label, k.count.lead, k.count.iv, k.count.demo, k.count.pilot, k.tgtPilot ?? '', k.tgtPilot == null ? '' : k.count.pilot - k.tgtPilot, k.pilots.map(shortBrand).join(', '), k.src])
  }
  const s3: Sheet = { name: 'Monthly', rows: m, widths: [12, 10, 14, 10, 10, 10, 10, 60, 50] }
  const s4: Sheet = {
    name: 'Notes',
    rows: [['How this sheet is counted'], [`Generated ${R.today} (IST) from the Restaurant Neo CRM (${R.leadCount} leads)`], ...LOGIC.map((t) => [t])],
    widths: [150],
    boldRows: [0],
  }
  return [s1, s2, s3, s4]
}

let CRC: Uint32Array | null = null
function crc32(b: Uint8Array): number {
  if (!CRC) {
    CRC = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      CRC[n] = c >>> 0
    }
  }
  let c = 0xffffffff
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const utf8 = (s: string) => new TextEncoder().encode(s)
const u16 = (v: number) => [v & 255, (v >> 8) & 255]
const u32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255]

function zip(files: { name: string; data: string }[]): Uint8Array {
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let off = 0
  for (const f of files) {
    const name = utf8(f.name)
    const data = utf8(f.data)
    const crc = crc32(data)
    const h = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)])
    chunks.push(h, name, data)
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off), ...name]))
    off += h.length + name.length + data.length
  }
  const cs = central.reduce((a, c) => a + c.length, 0)
  const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cs), ...u32(off), ...u16(0)])
  const all = [...chunks, ...central, end]
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0))
  let p = 0
  for (const c of all) {
    out.set(c, p)
    p += c.length
  }
  return out
}

const xml = (s: unknown) =>
  String(s)
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
function colName(i: number): string {
  let s = ''
  i++
  while (i > 0) {
    const m = (i - 1) % 26
    s = String.fromCharCode(65 + m) + s
    i = Math.floor((i - 1) / 26)
  }
  return s
}

function sheetXml(sh: Sheet): string {
  const rows = sh.rows
    .map((r, ri) => {
      const cells = r
        .map((v, ci) => {
          const ref = colName(ci) + (ri + 1)
          const hd = ri === 0 && sh.header !== false
          const st = hd ? 1 : sh.boldRows?.includes(ri) ? 3 : 2
          if (v === null || v === undefined || v === '') return `<c r="${ref}" s="${st}"/>`
          if (typeof v === 'number') return `<c r="${ref}" s="${hd ? 1 : 4}"><v>${v}</v></c>`
          return `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`
        })
        .join('')
      return `<row r="${ri + 1}">${cells}</row>`
    })
    .join('')
  const cols = '<cols>' + sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>'
  const view = `<sheetViews><sheetView workbookViewId="0">${
    sh.freezeCols
      ? `<pane xSplit="${sh.freezeCols}" ySplit="1" topLeftCell="${colName(sh.freezeCols)}2" activePane="bottomRight" state="frozen"/>`
      : '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
  }</sheetView></sheetViews>`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sh.header === false ? '' : view}${cols}<sheetData>${rows}</sheetData></worksheet>`
}

export function makeXlsx(sheets: Sheet[]): Uint8Array {
  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`
  const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  const wb = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`
  const wbr = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
  const styles =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF314DD0"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFE3E6EC"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
  return zip([
    { name: '[Content_Types].xml', data: ct },
    { name: '_rels/.rels', data: rels },
    { name: 'xl/workbook.xml', data: wb },
    { name: 'xl/_rels/workbook.xml.rels', data: wbr },
    { name: 'xl/styles.xml', data: styles },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) })),
  ])
}
