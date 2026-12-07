// Shadow GTM: turns the Google Sheet "Restaurant Neo CRM (master)" into the CrmData the GTM screens use.
// The server reads each tab as a raw grid of strings (header row first); this module does the rest.
// Pure and browser-safe: no I/O and no clock (the caller passes `now`).
// Columns are found by header name (trimmed, case-insensitive), never by letter, so moving a column is safe.
import { STATUS_TO_BUCKET } from './constants'
import { todayIst } from './logic'
import type { CrmData, Lead, NonRestaurantFirm, Partner, ReferralRow, Sentiment, SocialPost, TimelineEntry, TimelineItem, WaMetrics, WaSentiment } from './types'
import { brandKey, fmtShort, parseNoteDate, stageHit } from './weekly'

export const TAB_NAMES = { leads: 'Sheet1', partners: 'Channel partners', sentiment: 'Sentiment', nonRestaurant: 'Non-Restaurant funnel', social: 'Social agitation' } as const

/** Raw tab grids, each including its header row (Sheet row 1). */
export type SheetTabs = { leads: string[][]; partners: string[][]; sentiment: string[][]; nonRestaurant: string[][]; social?: string[][] }

/* ---------- grid access ---------- */

type SheetRow = { sheetRow: number; get: (header: string) => string }
type Table = { has: (header: string) => boolean; rows: SheetRow[] }

const norm = (s: unknown): string => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/** Header lookup by name. Data row i (0-based, after the header) is Sheet row i + 2. Ragged rows read as blank. */
function table(grid: unknown): Table {
  const g: unknown[] = Array.isArray(grid) ? grid : []
  const head = new Map<string, number>()
  const first: unknown[] = Array.isArray(g[0]) ? g[0] : []
  first.forEach((h, i) => {
    const k = norm(h)
    if (k && !head.has(k)) head.set(k, i)
  })
  const rows = g.slice(1).map((r, i) => {
    const cells: unknown[] = Array.isArray(r) ? r : []
    return {
      sheetRow: i + 2,
      get: (name: string) => {
        const c = head.get(norm(name))
        return c === undefined ? '' : String(cells[c] ?? '').trim()
      },
    }
  })
  return { has: (n) => head.has(norm(n)), rows }
}

const opt = (s: string): string | undefined => (s ? s : undefined)

/** Drop keys whose value is undefined, so empty Sheet cells leave no key behind. */
function compact<T extends object>(o: T): T {
  const r = o as Record<string, unknown>
  for (const k of Object.keys(r)) if (r[k] === undefined) delete r[k]
  return o
}

/* ---------- dates and numbers ---------- */

const pad2 = (v: string | number): string => String(v).padStart(2, '0')

function validIso(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d))
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null
  return `${y}-${pad2(m)}-${pad2(d)}`
}

/** "5-Dec-26", "05-Dec-2026", "24 Sep 2026", "2026-12-05" or "5/12/2026" (day first) to ISO; null if not a date. */
export function parseSheetDate(s: string | undefined): string | null {
  const t = String(s ?? '').trim()
  if (!t) return null
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\b/)
  if (m) return validIso(+m[1], +m[2], +m[3])
  m = t.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})\b/)
  if (m) return validIso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1])
  const iso = parseNoteDate(t)
  if (!iso) return null
  const [y, mo, d] = iso.split('-').map(Number)
  return validIso(y, mo, d)
}

const daysBetween = (fromIso: string, toIso: string): number => {
  const ms = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((ms(toIso) - ms(fromIso)) / 864e5)
}

/** "62%" -> 62, "1,234" -> 1234, "7/10" -> 7, blank or "n/a" -> null. */
export function parseNum(s: string | undefined): number | null {
  const m = String(s ?? '')
    .replace(/,/g, '')
    .match(/-?\d+(?:\.\d+)?/)
  return m ? Number(m[0]) : null
}

/** First rupee amount: "Rs 10,000", "₹15,000", "INR 12000" or "Rs 10k". */
export function parseRupees(s: string | undefined): number | undefined {
  const m = String(s ?? '').match(/(?:\brs\.?|\binr\b|₹)\s*(\d[\d,]*(?:\.\d+)?)\s*(k\b|lakh|lac)?/i)
  if (!m) return undefined
  const n = Number(m[1].replace(/,/g, ''))
  const mult = !m[2] ? 1 : /^k$/i.test(m[2]) ? 1000 : 100000
  return Number.isFinite(n) ? n * mult : undefined
}

/** An amount cell such as "20000", "20,000", "Rs 20,000" or "₹20k"; undefined when blank or not a number. */
export function parseAmount(s: string | undefined): number | undefined {
  const t = String(s ?? '').trim()
  if (!t) return undefined
  const plain = t.replace(/,/g, '')
  if (/^\d+(?:\.\d+)?$/.test(plain)) return Number(plain)
  return parseRupees(/^(?:rs|inr|₹)/i.test(t) ? t : `Rs ${t}`)
}

/* ---------- history (Sheet1 "Latest update", newest first) ---------- */

/** Split "Latest update" on " | ", drop the "Earlier: " prefix and blanks, keep the order (newest first). */
export function splitHistory(cell: string | undefined): string[] {
  return String(cell ?? '')
    .split(/\s\|\s/)
    .map((s) => s.trim().replace(/^earlier:\s*/i, '').trim())
    .filter(Boolean)
}

const MONTH: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }

// A note's leading date: "13 Nov:", "13-Nov-26:", "4 Nov 2026:", "04-Dec-26 1:16 PM:", "Tue, 14 Oct:", then an
// optional writer tag like "(Gagan)" before the separator. Unlike parseNoteDate it keeps a year written right before
// the colon ("4 Nov 2025:"). "Late Nov 2026:" has no day, so it stays undated.
const DATE_PREFIX =
  /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*(?:[-\s,]+(\d{4}|\d{2})(?!\d|:\d))?(?:[\s,]+(?:at\s+|[-\u00b7]\s*)?(\d{1,2}[:.]\d{2}(?:\s*[ap]\.?m\.?)?))?\s*(?:\([^)]{1,40}\)\s*(?=[:–—-]))?(?:[:–—-]\s*)?/i
// One to three words before the date and a colon after it ("As of 4 Nov 2026:", "Corrected 14 Nov:").
const LEAD_WORDS = /^(?:[A-Za-z]+\s+){1,3}(?=\d{1,2}[-\s][A-Za-z]{3})/

type NoteDate = { date: string | null; text: string; time: string }

/** The date a history segment starts with, the text after it and the time if written. A missing year is today's year
 * (last year when that would put the note more than a month ahead of today). */
export function noteDate(seg: string, today: string): NoteDate {
  const none: NoteDate = { date: null, text: seg, time: '' }
  const read = (s: string): { date: string; len: number; time: string; sep: boolean } | null => {
    const m = s.match(DATE_PREFIX)
    const mo = m ? MONTH[m[2].toLowerCase()] : undefined
    if (!m || !mo) return null
    const ty = +today.slice(0, 4)
    let y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : ty
    let iso = validIso(y, mo, +m[1])
    if (iso && !m[3] && daysBetween(today, iso) > 31) iso = validIso((y = ty - 1), mo, +m[1])
    if (!iso) return null
    return { date: iso, len: m[0].length, time: m[4] ? m[4].replace(/\s+/g, ' ').toUpperCase() : '', sep: /[:–—-]\s*$/.test(m[0]) }
  }
  const direct = read(seg)
  if (direct) return { date: direct.date, text: seg.slice(direct.len).trim() || seg, time: direct.time }
  const words = seg.match(LEAD_WORDS)
  if (!words) return none
  const later = read(seg.slice(words[0].length))
  // Keep the whole text here: the leading words ("Corrected") carry meaning.
  return later && later.sep ? { date: later.date, text: seg, time: later.time } : none
}

const WHO: [string, RegExp[]][] = [
  ['Raghav', [/\braghav\b/i, /\bCOS\b/]],
  ['Gagan', [/\bgagan\b/i]],
  ['Shadow GTM', [/\bshadow gtm\b/i]],
  ['CRM app', [/\bcrm app\b/i]],
]
const CHANNELS: [string, RegExp[]][] = [
  ['WhatsApp', [/whats\s?app/i, /\bWA\b/]],
  ['Call', [/\b(?:call|calls|called|calling|phone|spoke|rang)\b/i]],
  ['Email', [/\be-?mail(?:ed|s)?\b/i, /\bmailed\b/i]],
  ['Meeting', [/\bmeet(?:ing|s)?\b/i, /\bmet\b/i, /\bin[- ]person\b/i, /\bvisit(?:ed)?\b/i]],
  ['CRM app', [/\bcrm app\b/i]],
  ['Shadow GTM', [/\bshadow gtm\b/i]],
]
const detect = (list: [string, RegExp[]][], s: string): string[] => list.filter(([, res]) => res.some((r) => r.test(s))).map(([n]) => n)

function sourceOf(channels: string[]): string {
  return channels.find((c) => c === 'CRM app' || c === 'Shadow GTM') ?? channels[0] ?? ''
}

const addAll = (into: string[], from: string[]) => {
  for (const x of from) if (!into.includes(x)) into.push(x)
}

/** Group history segments by date, newest first; undated segments go last in one entry with date null. */
export function buildTimeline(history: readonly string[], today: string, nextStep?: string): TimelineEntry[] {
  const groups = new Map<string, TimelineEntry>()
  const undated: TimelineEntry = { date: null, who: [], channels: [], items: [], next: [] }
  for (const seg of history) {
    const { date, text, time } = noteDate(seg, today)
    const who = detect(WHO, seg)
    const channels = detect(CHANNELS, seg)
    const item: TimelineItem = { text, time, source: sourceOf(channels) }
    let e = date ? groups.get(date) : undated
    if (!e) {
      e = { date, who: [], channels: [], items: [], next: [] }
      groups.set(date!, e)
    }
    e.items.push(item)
    addAll(e.who, who)
    addAll(e.channels, channels)
  }
  const out = [...groups.values()].sort((a, b) => (a.date! < b.date! ? 1 : a.date! > b.date! ? -1 : 0))
  if (undated.items.length) out.push(undated)
  if (out.length && nextStep) out[0].next = [nextStep]
  return out
}

/** The newest note date that is not after today. */
function newestDate(history: readonly string[], today: string): string | null {
  let best: string | null = null
  for (const s of history) {
    const d = noteDate(s, today).date
    if (d && d <= today && (!best || d > best)) best = d
  }
  return best
}

const ONBOARDED = /\bonboarded\b/i
const NOT_ONBOARDED = /\bnot\s+(?:yet\s+)?(?:been\s+)?onboarded\b|\bto be onboarded\b|\bun-?onboarded\b|\brevers/i

/** onboarded ("2 Dec", or "Yes" when undated) and pilotGap, from the newest notes. */
function onboardedOf(history: readonly string[], status: string, today: string): { onboarded?: string; pilotGap?: string } {
  const notes = history.filter((s) => ONBOARDED.test(s) && !NOT_ONBOARDED.test(s))
  if (notes.length) {
    const dated = notes.map((s) => noteDate(s, today).date).find((d): d is string => !!d)
    return { onboarded: dated ? fmtShort(dated) : 'Yes' }
  }
  if (status !== 'Pilot') return {}
  const moved = history.find((s) => stageHit(s) === 'pilot')
  const d = moved ? noteDate(moved, today).date : null
  return { onboarded: d ? fmtShort(d) : 'Yes', pilotGap: 'Pilot, but ONBOARDED is not logged' }
}

/** Outlet count from Profile: "Outlets: 200+ across India" -> 200; also "12 outlets", "40+ outlets", "30 plus outlets",
 * "Single outlet". Anything vaguer ("Outlets: incl. ...", "Outlet count not known") stays unknown. */
export function outletsOf(profile: string | undefined): number | undefined {
  const p = String(profile ?? '')
  const m = p.match(/\boutlets?\s*:\s*(\d[\d,]*)/i) ?? p.match(/\b(\d[\d,]*)\s*(?:\+|plus\b)?\s*outlets?\b/i)
  if (m) return Number(m[1].replace(/,/g, ''))
  return /\b(?:single|one) outlet\b/i.test(p) ? 1 : undefined
}

/* ---------- score (SCORE_RUBRIC, plain keyword rules on the newest one or two notes) ---------- */

const BUCKET_POINTS: Record<string, number> = { TOFU: 10, MOFU: 25, BOFU: 45, 'Follow up': 10, Parked: 0 }
const DEMO_STATUSES = new Set(['Demo conducted', 'Demo completed', 'Pilot'])
const SHARE_VERB = /\b(?:shared|shares|share|sent|sending)\b/i
const SHARE_THING = /\b(?:data|reports?|statements?|logins?|access|files?)\b/i
const DECISION_MAKER = /\bdecision[- ]?makers?\b|\bowners?\b|\b(?:co-?)?founders?\b|\bcfo\b|\bdirectors?\b/i
const NO_REPLY = /\bno reply\b|\brnr\b|\bnot reachable\b|\bdid not pick|\bdidn'?t pick|\bno response\b/i
const COOLING = /\bcooling\b|\bstall(?:ed|ing|s)?\b|\bsoft no\b|\bnot now\b|\bon hold\b/i
const CAPPED = ['ohbambai', 'koriken']
export const SCORE_CAP_NOTE = 'Capped at 55 until the books-closed handover.'

export function recencyPoints(days: number): number {
  if (days <= 3) return 15
  if (days <= 7) return 8
  return Math.max(-15, 8 - 5 * Math.ceil((days - 7) / 7))
}

export function outletPoints(outlets: number | undefined): number {
  if (outlets === undefined) return 5
  if (outlets < 5) return 3
  if (outlets <= 60) return 15
  if (outlets <= 100) return 5
  return 0
}

type ScoreInput = { brand: string; status: string; bucket: string; contact?: string; pendingWith?: string; outlets?: number; history: readonly string[] }
type Score = Pick<Lead, 'score' | 'verdict' | 'confidence' | 'scoreParts' | 'scoreCap'>

export function scoreLead(l: ScoreInput, today: string): Score {
  const recent = l.history.slice(0, 2).join('\n')
  const newest = newestDate(l.history, today)
  const parts: Record<string, number | string> = {}
  parts.bucket = BUCKET_POINTS[l.bucket] ?? 0
  if (DEMO_STATUSES.has(l.status) || l.history.some((s) => stageHit(s) === 'demo')) parts.demo_done = 5
  parts.outlets = outletPoints(l.outlets)
  parts.recency = newest ? recencyPoints(daysBetween(newest, today)) : 'no dated note'
  if (SHARE_VERB.test(recent) && SHARE_THING.test(recent)) parts.files_shared = 10
  if (DECISION_MAKER.test(`${l.contact ?? ''}\n${recent}`)) parts.decision_maker = 10
  const pw = String(l.pendingWith ?? '').trim()
  const ball = !pw || /^(?:none|na|n\/a|-)$/i.test(pw) ? 0 : /^(?:raghav|gagan|us)\b/i.test(pw) ? 10 : 5
  if (ball) parts.ball = ball
  if (NO_REPLY.test(recent)) parts.no_reply = -10
  if (COOLING.test(recent)) parts.cooling = -10
  let score = Math.max(0, Math.min(100, Object.values(parts).reduce<number>((a, v) => a + (typeof v === 'number' ? v : 0), 0)))
  const key = brandKey(l.brand)
  let scoreCap: string | undefined
  if (CAPPED.some((p) => key.startsWith(p))) {
    scoreCap = SCORE_CAP_NOTE
    score = Math.min(score, 55)
  }
  const verdict = score >= 60 ? 'Hot' : score >= 40 ? 'Warm' : 'Cold'
  const known = (newest ? 1 : 0) + (l.outlets !== undefined ? 1 : 0)
  const confidence = known === 2 ? 'High' : known === 1 ? 'Medium' : 'Low'
  return compact({ score, verdict, confidence, scoreParts: parts, scoreCap })
}

/* ---------- sentiment ---------- */

const AT_RISK = /\bnot interested\b|\bhard no\b|\bclosed\b|\bcancel\w*|\bcomplaints?\b/i
const WARM = /\bkeen\b|\binterested\b|\bagreed\b|\bconfirmed\b|\bshared\b|\bpositive\b/i

/** Keyword read of the newest note, used when the Sentiment tab has no row for the lead. */
export function noteSentiment(history: readonly string[], today: string): Sentiment {
  const lastDate = newestDate(history, today) ?? ''
  const seg = history[0] ?? ''
  if (!seg) return { label: 'neutral', confidence: 'Low', reason: 'No notes yet', lastDate }
  const rules: [string, RegExp][] = [
    ['at risk', AT_RISK],
    ['cooling', COOLING],
    ['cooling', NO_REPLY],
    ['warm', WARM],
  ]
  for (const [label, re] of rules) {
    const m = seg.match(re)
    if (m) return { label, confidence: 'Low', reason: m[0], lastDate }
  }
  return { label: 'neutral', confidence: 'Low', reason: 'No clear signal in the latest note', lastDate }
}

/** The Sentiment tab's label, lower-cased and mapped to the board's columns. */
export function sentimentLabel(raw: string): string {
  const s = norm(raw)
  if (!s) return 'pending read'
  if (/pending|unread|not read/.test(s)) return 'pending read'
  if (/risk|negative|churn/.test(s)) return 'at risk'
  if (/cool|cold/.test(s)) return 'cooling'
  if (/warm|positive|hot/.test(s)) return 'warm'
  if (/neutral|mixed/.test(s)) return 'neutral'
  return s
}

/** "a: x; b: 3" -> { a: 'x', b: 3 }. Numbers become numbers, blanks become null. */
export function parsePredictors(s: string | undefined): Record<string, string | number | null> | undefined {
  const out: Record<string, string | number | null> = {}
  for (const part of String(s ?? '').split(';')) {
    const i = part.indexOf(':')
    if (i < 1) continue
    const k = part.slice(0, i).trim()
    const v = part.slice(i + 1).trim()
    if (!k) continue
    out[k] = !v ? null : /^-?\d+(?:\.\d+)?%?$/.test(v) ? parseNum(v) : v
  }
  return Object.keys(out).length ? out : undefined
}

function sentimentRows(grid: unknown): WaSentiment[] {
  const t = table(grid)
  const out: WaSentiment[] = []
  for (const r of t.rows) {
    const company = r.get('Company') || r.get('Group')
    if (!company) continue
    const txt = (h: string) => r.get(h) || null
    const msgs = r.get('Note').match(/(\d+)\s*msgs?\b/i)
    const metrics: WaMetrics = compact({
      conversionScore10: parseNum(r.get('Conversion /10')),
      proactivePct: parseNum(r.get('Proactive %')),
      reactivePct: parseNum(r.get('Reactive %')),
      pendingFromUsPct: parseNum(r.get('Pending from us %')),
      pendingFromCustomerPct: parseNum(r.get('Pending from customer %')),
      respTimeUsMin: parseNum(r.get('Avg response us (min)')),
      respTimeCustomerMin: parseNum(r.get('Avg response customer (min)')),
      momentum: txt('Momentum'),
      momentumConf: txt('Momentum conf'),
      nextAction: txt('Next best action'),
      nextOwner: txt('NBA owner'),
      nextActionConf: txt('NBA conf'),
      predictors: parsePredictors(r.get('Predictors')),
      nMessages: msgs ? Number(msgs[1]) : undefined,
    })
    out.push(
      compact({
        id: `wa-${r.sheetRow}`,
        company,
        contact: opt(r.get('Contact')),
        label: sentimentLabel(r.get('Sentiment (Jev)')),
        confidence: opt(r.get('Confidence')),
        reason: opt(r.get('Reason')),
        ask: opt(r.get('Pending risk/ask (ours)')),
        lastDate: parseSheetDate(r.get('Date')) ?? undefined,
        window: opt(r.get('Source')),
        metrics,
      }),
    )
  }
  return out
}

/** A Sentiment-tab row whose Company key and the lead's Firm key are prefixes of each other (newest row wins). */
function sentimentFor(firm: string, rows: readonly WaSentiment[]): WaSentiment | undefined {
  const k = brandKey(firm)
  if (k.length < 3) return undefined
  let best: WaSentiment | undefined
  for (const w of rows) {
    const c = brandKey(w.company)
    if (c.length < 3 || !(k.startsWith(c) || c.startsWith(k))) continue
    if (!best || (w.lastDate ?? '') > (best.lastDate ?? '')) best = w
  }
  return best
}

/* ---------- channel partners ---------- */

type PartnerRef = { partner: Partner; keys: string[]; first: RegExp | null }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function partnerRows(grid: unknown): PartnerRef[] {
  const t = table(grid)
  const out: PartnerRef[] = []
  for (const r of t.rows) {
    const raw = r.get('Name')
    if (!raw) continue
    const org = raw.match(/\(([^)]+)\)/)?.[1]?.trim()
    const name = raw.replace(/\s*\([^)]*\)\s*/g, ' ').trim() || raw
    const terms = r.get('Terms')
    const partner: Partner = compact({
      name,
      org: opt(org ?? ''),
      type: opt(r.get('Type')),
      contact: opt(r.get('Contact')),
      link: opt(r.get('Link')),
      status: opt(r.get('Status')),
      stage: opt(r.get('Stage')),
      nextStep: opt(r.get('Next step')),
      eta: opt(r.get('ETA')),
      owner: opt(r.get('Owner')),
      terms: opt(terms),
      rate: parseRupees(terms),
      paid: parseAmount(r.get('Paid (Rs)') || r.get('Paid')),
      update: opt(r.get('Latest update')),
      flags: [],
      referralList: [],
    })
    const keys = r
      .get('Lead match')
      .split('|')
      .map((k) => brandKey(k.trim().toLowerCase()))
      .filter(Boolean)
    const firstName = name.split(/\s+/)[0] ?? ''
    out.push({ partner, keys, first: firstName.length >= 3 ? new RegExp(`\\b${escapeRe(firstName)}\\b`, 'i') : null })
  }
  return out
}

/** Partner name for a lead: a "Lead match" key first, else the partner's first name in Referred by or the lead source. */
function referrerFor(firm: string, referredBy: string, leadSource: string, partners: readonly PartnerRef[]): string | undefined {
  const k = brandKey(firm)
  const byKey = partners.find((p) => p.keys.some((key) => k === key || k.startsWith(key)))
  if (byKey) return byKey.partner.name
  const viaSource = leadSource.match(/channel partner\s*[–—:-]\s*(.+)/i)?.[1] ?? ''
  const byName = partners.find((p) => p.first && (p.first.test(referredBy) || p.first.test(viaSource)))
  return byName?.partner.name
}

/* ---------- the whole Sheet ---------- */

const KNOWN_STATUS = new Map(Object.keys(STATUS_TO_BUCKET).map((s) => [norm(s), s]))
const canonStatus = (s: string): string => KNOWN_STATUS.get(norm(s)) ?? s

function leadRows(grid: unknown, partners: readonly PartnerRef[], wa: readonly WaSentiment[], today: string): Lead[] {
  const t = table(grid)
  for (const h of ['Firm', 'Status']) if (!t.has(h)) throw new Error(`${TAB_NAMES.leads} has no "${h}" column in its header row.`)
  const leads: Lead[] = []
  for (const r of t.rows) {
    const brand = r.get('Firm')
    if (!brand) continue
    const status = canonStatus(r.get('Status'))
    const bucket = STATUS_TO_BUCKET[status] ?? 'TOFU'
    const history = splitHistory(r.get('Latest update'))
    const profile = r.get('Profile')
    const outlets = outletsOf(profile)
    const contact = r.get('Person we met')
    const pendingWith = r.get('Pending with')
    const nextStep = r.get('Next step')
    const etaRaw = r.get('ETA')
    const referredBy = r.get('Referred by')
    const leadSource = r.get('Lead source')
    const match = sentimentFor(brand, wa)
    const sentiment: Sentiment = match
      ? { label: match.label, confidence: match.confidence ?? '', reason: match.reason ?? '', lastDate: match.lastDate ?? '' }
      : noteSentiment(history, today)
    leads.push(
      compact({
        row: r.sheetRow,
        brand,
        status,
        stage: status,
        bucket,
        bucketConf: 1,
        bucketReason: 'From the Status column.',
        ...scoreLead({ brand, status, bucket, contact, pendingWith, outlets, history }, today),
        owner: opt(r.get('Owner')),
        funnel: opt(r.get('Funnel')),
        contact: opt(contact),
        pendingWith: opt(pendingWith),
        nextStep: opt(nextStep),
        eta: parseSheetDate(etaRaw),
        etaRaw: opt(etaRaw),
        outlets,
        expansionStars: opt(r.get('Expansion stars')),
        franchise: opt(r.get('Franchise?')),
        ...onboardedOf(history, status, today),
        referrer: referrerFor(brand, referredBy, leadSource, partners),
        referredBy: opt(referredBy),
        countsForFee: opt(r.get('Counts for fee')),
        areas: [],
        likelyPath: opt(r.get('Likely path')),
        stuckReason: opt(r.get('Stuck reason')),
        parkReason: opt(r.get('Park reason')),
        leadSource: opt(leadSource),
        sourceUrl: opt(r.get('Source URL')),
        blocker: opt(r.get('Blocker')),
        profile: opt(profile),
        software: opt(r.get('Accounting software and POS')),
        firstMet: opt(r.get('Date first met')),
        problem: opt(r.get('Their problem')),
        whyCare: opt(r.get('Why they care')),
        offer: opt(r.get('What we offer them')),
        notResonate: opt(r.get('Why it did not resonate')),
        sentiment,
        timeline: buildTimeline(history, today, nextStep),
        history,
      } satisfies Lead),
    )
  }
  return leads
}

function nonRestaurantRows(grid: unknown): NonRestaurantFirm[] {
  const out: NonRestaurantFirm[] = []
  for (const r of table(grid).rows) {
    const firm = r.get('Firm')
    if (!firm) continue
    out.push(
      compact({
        firm,
        segment: opt(r.get('Segment')),
        status: opt(r.get('Status')),
        contacts: opt(r.get('Contacts')),
        profile: opt(r.get('Profile')),
        needs: opt(r.get('Their needs')),
        commercials: opt(r.get('Commercials')),
        nextStep: opt(r.get('Next step')),
        pendingWith: opt(r.get('Pending with')),
        eta: opt(r.get('ETA')),
        update: opt(r.get('Latest update')),
        source: opt(r.get('Source')),
      }),
    )
  }
  return out
}

function socialRows(grid: unknown): SocialPost[] {
  const out: SocialPost[] = []
  for (const r of table(grid).rows) {
    const brand = r.get('Brand name')
    if (!brand) continue
    out.push(
      compact({
        brand,
        outlets: opt(r.get('No. of outlets')),
        problem: opt(r.get('What is the problem')),
        offer: opt(r.get('What we offer')),
        howReached: opt(r.get('How we reached')),
        pendingAt: opt(r.get('Where is it pending')),
        lastUpdate: opt(r.get('Last update')),
        status: opt(r.get('Status')),
        handle: opt(r.get('Person/handle')),
        platform: opt(r.get('Platform')),
        postUrl: opt(r.get('Post URL')),
        city: opt(r.get('City')),
        verdict: opt(r.get('Jev verdict')),
        verdictConf: opt(r.get('Jev confidence')),
        dripChannel: opt(r.get('Drip channel')),
        dripDue: opt(r.get('Drip step 1 due')),
        inMainCrm: opt(r.get('In main CRM?')),
        postDate: opt(r.get('Post date')),
        addedOn: opt(r.get('Added on')),
      }),
    )
  }
  return out
}

/** The Sheet's tabs as CrmData. Throws when Sheet1 has no Firm or Status header; other missing tabs give empty lists. */
export function crmFromSheet(tabs: SheetTabs, now: Date): CrmData {
  const today = todayIst(now.getTime())
  const refs = partnerRows(tabs?.partners)
  const waSentiment = sentimentRows(tabs?.sentiment)
  const leads = leadRows(tabs?.leads, refs, waSentiment, today)
  const partners = refs.map(({ partner }) => {
    const mine = leads.filter((l) => l.referrer === partner.name)
    const referralList: ReferralRow[] = mine.map((l, i) => compact({ n: i + 1, brand: l.brand, outlets: l.outlets, update: l.status }))
    const owed = mine.filter((l) => /^owed/i.test(l.countsForFee ?? '')).length
    return compact({ ...partner, referralList, referredListCount: referralList.length, owedNote: owed ? `${owed} owed` : undefined })
  })
  return {
    leads,
    partners,
    nonRestaurant: nonRestaurantRows(tabs?.nonRestaurant),
    waSentiment,
    social: socialRows(tabs?.social),
    live: true,
    snapshot: now.toISOString(),
  }
}
