// Fixtures are made up (no real businesses, people, phones or emails).
import { describe, expect, it } from 'vitest'
import {
  buildTimeline,
  crmFromSheet,
  noteDate,
  outletPoints,
  outletsOf,
  parseAmount,
  parseNum,
  parsePredictors,
  parseRupees,
  parseSheetDate,
  recencyPoints,
  SCORE_CAP_NOTE,
  sentimentLabel,
  splitHistory,
  TAB_NAMES,
  type SheetTabs,
} from './sheet-read'

const NOW = new Date('2026-12-04T06:30:00Z') // 12:00 IST
const TODAY = '2026-12-04'

const LEAD_HEAD = [
  'Firm', 'Status', 'Profile', 'Accounting software and POS', 'Person we met', 'Date first met', 'Their problem', 'Why they care',
  'What we offer them', 'Blocker', 'Pending with', 'Next step', 'ETA', 'Latest update', 'Why it did not resonate', 'Referred by',
  'Counts for fee', 'Park reason', 'Lead source', 'Source URL', 'Expansion stars', 'Franchise?', 'Stuck reason', 'Likely path', 'Funnel', 'Owner',
]
const PARTNER_HEAD = ['Name', 'Type', 'Contact', 'Link', 'Terms', 'Status', 'Latest update', 'Stage', 'Next step', 'ETA', 'Owner', 'Sheet1 row', 'Lead match']
const SENT_HEAD = [
  'Date', 'Group', 'Company', 'Contact', 'Sentiment (Jev)', 'Confidence', 'Reason', 'Pending risk/ask (ours)', 'Source', 'Conversion /10',
  'Proactive %', 'Reactive %', 'Pending from us %', 'Pending from customer %', 'Avg response us (min)', 'Avg response customer (min)',
  'Momentum', 'Momentum conf', 'Next best action', 'NBA owner', 'NBA conf', 'Predictors', 'Note',
]
const NR_HEAD = ['Firm', 'Segment', 'Status', 'Contacts', 'Profile', 'Their needs', 'Commercials', 'Next step', 'Pending with', 'ETA', 'Latest update', 'Source']

const grid = (head: string[], rows: Record<string, string>[]): string[][] => [head, ...rows.map((r) => head.map((h) => r[h] ?? ''))]

const LEADS: Record<string, string>[] = [
  {
    Firm: 'Alpha Diner',
    Status: 'Pilot',
    Profile: 'Outlets: 12 across the city',
    'Person we met': 'Owner, A. Test',
    'Pending with': 'Raghav',
    'Next step': 'Share first reconciliation',
    ETA: '5-Dec-26',
    'Latest update':
      '04-Dec-26 1:16 PM: Owner shared bank statements on WhatsApp (Gagan) | Earlier: 2 Dec: Onboarded, POS access given | Earlier: 28-Nov-26: Moved Demo conducted → Pilot (CRM app) | Earlier: 2 Dec: COS call with finance | Earlier: Late Nov 2026: intro call',
    'Referred by': 'Asha',
    'Counts for fee': 'Owed (per Raghav 4-Nov)',
    'Lead source': 'Channel partner – Asha',
    Owner: 'Raghav',
    Funnel: 'SMB',
  },
  {
    Firm: 'Beta Cafe',
    Status: 'Pilot',
    'Latest update': '20 Nov: Moved Demo conducted → Pilot (CRM app) | Earlier: 18 Nov: not onboarded yet, waiting on logins',
  },
  { Firm: '', Status: 'Introduction', 'Latest update': 'a row with no firm' },
  {
    Firm: 'Gamma Kitchen',
    Status: 'Introduction',
    Profile: 'Outlets: 200+ pan India',
    'Pending with': 'None',
    'Latest update': '13 Nov: no reply after two calls | Earlier: 4 Nov 2026: soft no, call next month',
  },
  {
    Firm: 'Oh Bambai Test',
    Status: 'Demo conducted',
    Profile: 'Outlets: 8',
    'Person we met': 'Founder',
    'Pending with': 'Gagan',
    'Latest update': '3 Dec: data shared, founder keen',
  },
  {
    Firm: 'Delta Foods',
    Status: 'follow up',
    ETA: '05-Dec-2026',
    'Date first met': '1-Oct-26',
    'Pending with': 'Their CA',
    'Latest update': '1 Dec: sent the proposal by email',
  },
  { Firm: 'Epsilon Sweets', Status: 'Discard' },
  { Firm: 'Zeta Biryani', Status: 'Evaluating', 'Latest update': '30 Nov: not interested right now' },
  { Firm: 'Theta Grill', Status: 'Yet to be connected', 'Lead source': 'Channel partner – Ravi', ETA: 'next week' },
]

const PARTNERS: Record<string, string>[] = [
  {
    Name: 'Asha Testpartner (Example Org)',
    Type: 'Consultant',
    Contact: '+91 90000 00000',
    Link: 'https://example.com/asha',
    Terms: 'Rs 10,000 per onboarded lead',
    Status: 'Active',
    'Latest update': 'Sent two more names',
    Stage: 'Referring',
    'Next step': 'Call on Monday',
    ETA: '8-Dec-26',
    Owner: 'Raghav',
  },
  { Name: 'Ravi Sample', Terms: '₹15,000 flat', 'Lead match': 'Delta | nothing here' },
  { Name: '', Terms: 'Rs 5,000' },
]

const SENTIMENT: Record<string, string>[] = [
  {
    Date: '2-Dec-26',
    Group: 'Zeta group',
    Company: 'Zeta Biryani House',
    Contact: 'Manager',
    'Sentiment (Jev)': 'Warm',
    Confidence: 'High',
    Reason: 'Quick replies',
    'Pending risk/ask (ours)': 'Wants the report',
    Source: 'Last 30 days',
    'Conversion /10': '7/10',
    'Proactive %': '62%',
    'Reactive %': '38 %',
    'Pending from us %': '',
    'Pending from customer %': '10',
    'Avg response us (min)': '1,234',
    'Avg response customer (min)': 'n/a',
    Momentum: 'Rising',
    'Momentum conf': '0.7',
    'Next best action': 'Send report',
    'NBA owner': 'Us',
    Predictors: 'replies: fast; tone: 0.8; empty:',
    Note: '7 msgs in window',
  },
  { Company: '', Group: '' },
  { Company: 'Other Co', 'Sentiment (Jev)': 'At Risk', Date: 'sometime' },
]

const NON_REST: Record<string, string>[] = [
  { Firm: 'Kappa Retail', Segment: 'Retail', Status: 'Evaluating', 'Their needs': 'GST filing', ETA: '10-Dec-26', 'Latest update': 'Quote shared' },
  { Firm: '', Segment: 'Ignored' },
]

const SOCIAL_HEAD = [
  'Brand name', 'No. of outlets', 'What is the problem', 'What we offer', 'How we reached', 'Where is it pending', 'Last update', 'Status',
  'Person/handle', 'Platform', 'Post URL', 'City', 'Jev verdict', 'Jev confidence', 'Drip channel', 'Drip step 1 due', 'In main CRM?', 'Post date', 'Added on',
]
const SOCIAL: Record<string, string>[] = [
  {
    'Brand name': 'Omega Cafe',
    'No. of outlets': '6',
    'What is the problem': 'Aggregator payouts do not match',
    'What we offer': 'Daily payout recon',
    'How we reached': 'LinkedIn DM',
    'Where is it pending': 'Founder reply',
    'Last update': 'DM sent 2 Dec',
    Status: 'Reached out',
    'Person/handle': '@omega_founder',
    Platform: 'LinkedIn',
    'Post URL': 'https://example.com/post/1',
    City: 'Bengaluru',
    'Jev verdict': 'Good fit',
    'Jev confidence': 'High',
    'Drip channel': 'LinkedIn',
    'Drip step 1 due': '5-Dec-26',
    'In main CRM?': 'No',
    'Post date': '1-Dec-26',
    'Added on': '2-Dec-26',
  },
  { 'Brand name': '', Status: 'Ignored' },
]

const TABS: SheetTabs = {
  leads: grid(LEAD_HEAD, LEADS),
  partners: grid(PARTNER_HEAD, PARTNERS),
  sentiment: grid(SENT_HEAD, SENTIMENT),
  nonRestaurant: grid(NR_HEAD, NON_REST),
  social: grid(SOCIAL_HEAD, SOCIAL),
}

const data = crmFromSheet(TABS, NOW)
const byBrand = (b: string) => data.leads.find((l) => l.brand === b)!

describe('crmFromSheet: shape', () => {
  it('exports the tab names', () => {
    expect(TAB_NAMES).toEqual({ leads: 'Sheet1', partners: 'Channel partners', sentiment: 'Sentiment', nonRestaurant: 'Non-Restaurant funnel', social: 'Social agitation' })
  })

  it('marks the data live, with the snapshot time', () => {
    expect(data.live).toBe(true)
    expect(data.snapshot).toBe(NOW.toISOString())
  })

  it('skips blank Firm rows and keeps Sheet row numbers (header is row 1)', () => {
    expect(data.leads.map((l) => [l.row, l.brand])).toEqual([
      [2, 'Alpha Diner'],
      [3, 'Beta Cafe'],
      [5, 'Gamma Kitchen'],
      [6, 'Oh Bambai Test'],
      [7, 'Delta Foods'],
      [8, 'Epsilon Sweets'],
      [9, 'Zeta Biryani'],
      [10, 'Theta Grill'],
    ])
  })

  it('maps the direct columns and omits empty ones', () => {
    const a = byBrand('Alpha Diner')
    expect(a).toMatchObject({
      status: 'Pilot',
      stage: 'Pilot',
      bucket: 'BOFU',
      bucketConf: 1,
      bucketReason: 'From the Status column.',
      contact: 'Owner, A. Test',
      pendingWith: 'Raghav',
      nextStep: 'Share first reconciliation',
      etaRaw: '5-Dec-26',
      eta: '2026-12-05',
      outlets: 12,
      referredBy: 'Asha',
      countsForFee: 'Owed (per Raghav 4-Nov)',
      leadSource: 'Channel partner – Asha',
      owner: 'Raghav',
      funnel: 'SMB',
      areas: [],
    })
    expect('software' in a).toBe(false)
    expect('blocker' in a).toBe(false)
    expect('sourceUrl' in a).toBe(false)
  })

  it('finds columns by header name in any order, trimmed and case-insensitive', () => {
    const head = [...LEAD_HEAD].reverse().map((h) => `  ${h.toUpperCase()} `)
    const rows = LEADS.map((r) => [...LEAD_HEAD].reverse().map((h) => r[h] ?? ''))
    const shuffled = crmFromSheet({ ...TABS, leads: [head, ...rows] }, NOW)
    expect(shuffled.leads).toEqual(data.leads)
  })

  it('throws naming the missing header', () => {
    const noStatus = LEAD_HEAD.filter((h) => h !== 'Status')
    expect(() => crmFromSheet({ ...TABS, leads: [noStatus, ['Alpha Diner']] }, NOW)).toThrow(/"Status"/)
    expect(() => crmFromSheet({ ...TABS, leads: [['Status'], ['Pilot']] }, NOW)).toThrow(/"Firm"/)
  })

  it('gives empty arrays for missing or empty tabs', () => {
    const d = crmFromSheet({ leads: TABS.leads, partners: [], sentiment: undefined as unknown as string[][], nonRestaurant: [[]] }, NOW)
    expect(d.partners).toEqual([])
    expect(d.waSentiment).toEqual([])
    expect(d.nonRestaurant).toEqual([])
    expect(d.leads).toHaveLength(8)
  })

  it('reads ragged rows (shorter than the header) as blanks', () => {
    const d = crmFromSheet({ ...TABS, leads: [LEAD_HEAD, ['Short Row', 'Parked']] }, NOW)
    expect(d.leads[0]).toMatchObject({ brand: 'Short Row', status: 'Parked', bucket: 'Parked', eta: null, history: [], timeline: [] })
  })

  it('canonicalises the Status case and maps unknown statuses to TOFU', () => {
    expect(byBrand('Delta Foods')).toMatchObject({ status: 'Follow up', bucket: 'Follow up' })
    const d = crmFromSheet({ ...TABS, leads: [['Firm', 'Status'], ['Odd Co', 'Something new']] }, NOW)
    expect(d.leads[0]).toMatchObject({ status: 'Something new', stage: 'Something new', bucket: 'TOFU' })
  })
})

describe('dates', () => {
  it('parses ETA formats', () => {
    expect(parseSheetDate('5-Dec-26')).toBe('2026-12-05')
    expect(parseSheetDate('05-Dec-26')).toBe('2026-12-05')
    expect(parseSheetDate('05-Dec-2026')).toBe('2026-12-05')
    expect(parseSheetDate('24 Sep 2026')).toBe('2026-09-24')
    expect(parseSheetDate('2026-12-05')).toBe('2026-12-05')
    expect(parseSheetDate('5/12/2026')).toBe('2026-12-05')
    expect(parseSheetDate('31-Feb-26')).toBeNull()
    expect(parseSheetDate('next week')).toBeNull()
    expect(parseSheetDate('')).toBeNull()
    expect(byBrand('Delta Foods').eta).toBe('2026-12-05')
    expect(byBrand('Theta Grill')).toMatchObject({ eta: null, etaRaw: 'next week' })
  })

  it('reads each history date format', () => {
    expect(noteDate('13-Nov-26: met the owner', TODAY)).toEqual({ date: '2026-11-13', text: 'met the owner', time: '' })
    expect(noteDate('13 Nov: met the owner', TODAY)).toEqual({ date: '2026-11-13', text: 'met the owner', time: '' })
    expect(noteDate('4 Nov 2026: call done', TODAY)).toEqual({ date: '2026-11-04', text: 'call done', time: '' })
    expect(noteDate('4 Nov 2025: call done', TODAY).date).toBe('2025-11-04')
    expect(noteDate('04-Dec-26 1:16 PM: shared logins', TODAY)).toEqual({ date: '2026-12-04', text: 'shared logins', time: '1:16 PM' })
    expect(noteDate('Tue, 14 Oct: demo', TODAY)).toEqual({ date: '2026-10-14', text: 'demo', time: '' })
    expect(noteDate('13 Nov (Gagan): visited', TODAY)).toEqual({ date: '2026-11-13', text: 'visited', time: '' })
    expect(noteDate('As of 4 Nov 2026: still waiting', TODAY)).toEqual({ date: '2026-11-04', text: 'As of 4 Nov 2026: still waiting', time: '' })
    expect(noteDate('Late Nov 2026: intro call', TODAY)).toEqual({ date: null, text: 'Late Nov 2026: intro call', time: '' })
    expect(noteDate('3 outlets: all in one city', TODAY).date).toBeNull()
  })

  it('puts a yearless note more than a month ahead into last year', () => {
    expect(noteDate('28 Dec: call', '2027-01-05').date).toBe('2026-12-28')
    expect(noteDate('28 Dec: call', TODAY).date).toBe('2026-12-28')
    expect(noteDate('15 Jan: call', TODAY).date).toBe('2026-01-15')
  })
})

describe('history and timeline', () => {
  it('splits on " | ", drops "Earlier: " and blanks, keeps newest first', () => {
    expect(splitHistory('3 Dec: b | Earlier: 2 Dec: a |  | Earlier:  1 Dec: z')).toEqual(['3 Dec: b', '2 Dec: a', '1 Dec: z'])
    expect(splitHistory('')).toEqual([])
    expect(splitHistory('a|b')).toEqual(['a|b'])
    expect(byBrand('Alpha Diner').history).toHaveLength(5)
  })

  it('groups by date, newest first, undated last', () => {
    const t = byBrand('Alpha Diner').timeline
    expect(t.map((e) => e.date)).toEqual(['2026-12-04', '2026-12-02', '2026-11-28', null])
    expect(t[0]).toEqual({
      date: '2026-12-04',
      who: ['Gagan'],
      channels: ['WhatsApp'],
      items: [{ text: 'Owner shared bank statements on WhatsApp (Gagan)', time: '1:16 PM', source: 'WhatsApp' }],
      next: ['Share first reconciliation'],
    })
    expect(t[1].items.map((i) => i.text)).toEqual(['Onboarded, POS access given', 'COS call with finance'])
    expect(t[1].who).toEqual(['Raghav'])
    expect(t[1].channels).toEqual(['Call'])
    expect(t[1].next).toEqual([])
    expect(t[2]).toMatchObject({ who: ['CRM app'], channels: ['CRM app'], items: [{ source: 'CRM app' }] })
    expect(t[3]).toMatchObject({ date: null, items: [{ text: 'Late Nov 2026: intro call', time: '' }], next: [] })
  })

  it('detects Shadow GTM, email and meetings', () => {
    const t = buildTimeline(['2 Dec: Moved Introduction → Intent verified (Shadow GTM)', '1 Dec: met in person, then emailed the deck'], TODAY)
    expect(t[0]).toMatchObject({ who: ['Shadow GTM'], channels: ['Shadow GTM'], items: [{ source: 'Shadow GTM' }] })
    expect(t[1].channels).toEqual(['Email', 'Meeting'])
  })

  it('gives an empty timeline for an empty cell', () => {
    expect(byBrand('Epsilon Sweets').timeline).toEqual([])
    expect(byBrand('Epsilon Sweets').history).toEqual([])
  })
})

describe('onboarded and pilotGap', () => {
  it('uses the newest onboarded note', () => {
    expect(byBrand('Alpha Diner').onboarded).toBe('2 Dec')
    expect(byBrand('Alpha Diner').pilotGap).toBeUndefined()
  })

  it('falls back to the Pilot move and flags the gap, skipping "not onboarded"', () => {
    expect(byBrand('Beta Cafe')).toMatchObject({ onboarded: '20 Nov', pilotGap: 'Pilot, but ONBOARDED is not logged' })
  })

  it('says Yes for a Pilot with no dated move, and nothing for others', () => {
    const d = crmFromSheet({ ...TABS, leads: [['Firm', 'Status', 'Latest update'], ['P Co', 'Pilot', ''], ['Q Co', 'Evaluating', '2 Dec: onboarding reversed']] }, NOW)
    expect(d.leads[0]).toMatchObject({ onboarded: 'Yes', pilotGap: 'Pilot, but ONBOARDED is not logged' })
    expect(d.leads[1].onboarded).toBeUndefined()
  })
})

describe('score', () => {
  it('adds every part and clamps at 100', () => {
    const a = byBrand('Alpha Diner')
    expect(a.scoreParts).toEqual({ bucket: 45, demo_done: 5, outlets: 15, recency: 15, files_shared: 10, decision_maker: 10, ball: 10 })
    expect(a).toMatchObject({ score: 100, verdict: 'Hot', confidence: 'High' })
  })

  it('applies stall decay, no reply and cooling, and clamps at 0', () => {
    const g = byBrand('Gamma Kitchen')
    expect(g.scoreParts).toEqual({ bucket: 10, outlets: 0, recency: -2, no_reply: -10, cooling: -10 })
    expect(g).toMatchObject({ score: 0, verdict: 'Cold', confidence: 'High' })
  })

  it('caps Oh Bambai and Koriken at 55', () => {
    const o = byBrand('Oh Bambai Test')
    expect(o.scoreParts).toEqual({ bucket: 25, demo_done: 5, outlets: 15, recency: 15, files_shared: 10, decision_maker: 10, ball: 10 })
    expect(o).toMatchObject({ score: 55, verdict: 'Warm', scoreCap: SCORE_CAP_NOTE })
    expect(byBrand('Alpha Diner').scoreCap).toBeUndefined()
  })

  it('gives a named other party 5, unknown outlets 5, and Low confidence with nothing known', () => {
    expect(byBrand('Delta Foods').scoreParts).toEqual({ bucket: 10, outlets: 5, recency: 15, ball: 5 })
    expect(byBrand('Delta Foods')).toMatchObject({ score: 35, verdict: 'Cold', confidence: 'Medium' })
    const e = byBrand('Epsilon Sweets')
    expect(e.scoreParts).toEqual({ bucket: 0, outlets: 5, recency: 'no dated note' })
    expect(e).toMatchObject({ score: 5, confidence: 'Low' })
  })

  it('counts a demo stage change in history', () => {
    const d = crmFromSheet({ ...TABS, leads: [['Firm', 'Status', 'Latest update'], ['R Co', 'Follow up', '1 Dec: Moved Evaluating → Demo conducted (CRM app)']] }, NOW)
    expect(d.leads[0].scoreParts.demo_done).toBe(5)
  })

  it('bands recency and outlets', () => {
    expect([0, 3, 4, 7, 8, 14, 15, 21, 28, 35, 90].map(recencyPoints)).toEqual([15, 15, 8, 8, 3, 3, -2, -2, -7, -12, -15])
    expect([undefined, 1, 4, 5, 60, 61, 100, 101].map(outletPoints)).toEqual([5, 3, 3, 15, 15, 5, 5, 0])
  })

  it('reads outlets from Profile', () => {
    expect(outletsOf('Outlets: 200+ pan India')).toBe(200)
    expect(outletsOf('Outlets: 1,200')).toBe(1200)
    expect(outletsOf('Cloud kitchen, 12 outlets in two cities')).toBe(12)
    expect(outletsOf('40+ outlets')).toBe(40)
    expect(outletsOf('30 plus outlets')).toBe(30)
    expect(outletsOf('Single outlet, family run')).toBe(1)
    expect(outletsOf('Outlets: incl. franchise')).toBeUndefined()
    expect(outletsOf(undefined)).toBeUndefined()
  })
})

describe('channel partners', () => {
  it('maps every Channel partners column it shows, skipping blank names', () => {
    expect(data.partners.map((p) => p.name)).toEqual(['Asha Testpartner', 'Ravi Sample'])
    const asha = data.partners[0]
    expect(asha).toMatchObject({
      org: 'Example Org',
      type: 'Consultant',
      contact: '+91 90000 00000',
      link: 'https://example.com/asha',
      status: 'Active',
      stage: 'Referring',
      nextStep: 'Call on Monday',
      eta: '8-Dec-26',
      owner: 'Raghav',
      terms: 'Rs 10,000 per onboarded lead',
      rate: 10000,
      update: 'Sent two more names',
      flags: [],
    })
    expect(data.partners[1]).not.toHaveProperty('contact')
    expect(data.partners[1].rate).toBe(15000)
  })

  it('reads an optional Paid (Rs) column; blank or missing means not tracked (7 Dec 2026)', () => {
    expect(data.partners[0]).not.toHaveProperty('paid')
    const rows = [{ ...PARTNERS[0], 'Paid (Rs)': '20,000' }, { ...PARTNERS[1], 'Paid (Rs)': '' }]
    const d = crmFromSheet({ ...TABS, partners: grid([...PARTNER_HEAD, 'Paid (Rs)'], rows) }, NOW)
    expect(d.partners[0].paid).toBe(20000)
    expect(d.partners[1]).not.toHaveProperty('paid')
    const plain = crmFromSheet({ ...TABS, partners: grid([...PARTNER_HEAD, 'Paid'], [{ ...PARTNERS[0], Paid: 'Rs 5,000' }]) }, NOW)
    expect(plain.partners[0].paid).toBe(5000)
  })

  it('parseAmount reads plain and rupee amounts', () => {
    expect([parseAmount('20000'), parseAmount('20,000'), parseAmount('Rs 20,000'), parseAmount('₹20k'), parseAmount('15k')]).toEqual([20000, 20000, 20000, 20000, 15000])
    expect([parseAmount(''), parseAmount(undefined), parseAmount('not paid')]).toEqual([undefined, undefined, undefined])
  })

  it('matches by Lead match key first, else by first name in Referred by or the lead source', () => {
    expect(byBrand('Delta Foods').referrer).toBe('Ravi Sample')
    expect(byBrand('Alpha Diner').referrer).toBe('Asha Testpartner')
    expect(byBrand('Theta Grill').referrer).toBe('Ravi Sample')
    expect(byBrand('Gamma Kitchen').referrer).toBeUndefined()
  })

  it('lists referred leads without contacts, with the owed count', () => {
    const [asha, ravi] = data.partners
    expect(asha.referralList).toEqual([{ n: 1, brand: 'Alpha Diner', outlets: 12, update: 'Pilot' }])
    expect(asha).toMatchObject({ referredListCount: 1, owedNote: '1 owed' })
    expect(ravi.referralList).toEqual([
      { n: 1, brand: 'Delta Foods', update: 'Follow up' },
      { n: 2, brand: 'Theta Grill', update: 'Yet to be connected' },
    ])
    expect(ravi.owedNote).toBeUndefined()
  })

  it('parses rupee amounts', () => {
    expect(parseRupees('Rs 10,000 per lead')).toBe(10000)
    expect(parseRupees('₹15,000')).toBe(15000)
    expect(parseRupees('INR 12000')).toBe(12000)
    expect(parseRupees('Rs. 10k per lead')).toBe(10000)
    expect(parseRupees('10 percent')).toBeUndefined()
  })
})

describe('sentiment', () => {
  it('maps the Sentiment tab with robust numbers', () => {
    expect(data.waSentiment).toHaveLength(2)
    expect(data.waSentiment[0]).toEqual({
      id: 'wa-2',
      company: 'Zeta Biryani House',
      contact: 'Manager',
      label: 'warm',
      confidence: 'High',
      reason: 'Quick replies',
      ask: 'Wants the report',
      lastDate: '2026-12-02',
      window: 'Last 30 days',
      metrics: {
        conversionScore10: 7,
        proactivePct: 62,
        reactivePct: 38,
        pendingFromUsPct: null,
        pendingFromCustomerPct: 10,
        respTimeUsMin: 1234,
        respTimeCustomerMin: null,
        momentum: 'Rising',
        momentumConf: '0.7',
        nextAction: 'Send report',
        nextOwner: 'Us',
        nextActionConf: null,
        predictors: { replies: 'fast', tone: 0.8, empty: null },
        nMessages: 7,
      },
    })
    expect(data.waSentiment[1]).toMatchObject({ id: 'wa-4', company: 'Other Co', label: 'at risk' })
    expect(data.waSentiment[1].lastDate).toBeUndefined()
  })

  it('overrides the note rubric when a Sentiment row matches the lead', () => {
    expect(byBrand('Zeta Biryani').sentiment).toEqual({ label: 'warm', confidence: 'High', reason: 'Quick replies', lastDate: '2026-12-02' })
  })

  it('falls back to keywords on the newest note', () => {
    expect(byBrand('Gamma Kitchen').sentiment).toEqual({ label: 'cooling', confidence: 'Low', reason: 'no reply', lastDate: '2026-11-13' })
    expect(byBrand('Oh Bambai Test').sentiment).toMatchObject({ label: 'warm', reason: 'shared' })
    expect(byBrand('Delta Foods').sentiment).toMatchObject({ label: 'neutral', lastDate: '2026-12-01' })
    expect(byBrand('Epsilon Sweets').sentiment).toEqual({ label: 'neutral', confidence: 'Low', reason: 'No notes yet', lastDate: '' })
    const d = crmFromSheet({ ...TABS, sentiment: [], leads: [['Firm', 'Status', 'Latest update'], ['Zeta Biryani', 'Evaluating', '30 Nov: not interested right now']] }, NOW)
    expect(d.leads[0].sentiment).toMatchObject({ label: 'at risk', reason: 'not interested' })
  })

  it('maps labels to the board columns', () => {
    expect(['Warm', 'NEUTRAL', 'Cooling', 'At risk', 'Pending read', '', 'Positive', 'Other'].map(sentimentLabel)).toEqual([
      'warm', 'neutral', 'cooling', 'at risk', 'pending read', 'pending read', 'warm', 'other',
    ])
  })

  it('parses numbers and predictors', () => {
    expect(['62%', '1,234', '7/10', '-3.5', '', 'n/a', undefined].map((s) => parseNum(s))).toEqual([62, 1234, 7, -3.5, null, null, null])
    expect(parsePredictors('a: x; b: 3; c: 40%; no colon; : v')).toEqual({ a: 'x', b: 3, c: 40 })
    expect(parsePredictors('')).toBeUndefined()
  })
})

describe('non-restaurant funnel', () => {
  it('maps the tab 1:1 and skips blank firms', () => {
    expect(data.nonRestaurant).toEqual([{ firm: 'Kappa Retail', segment: 'Retail', status: 'Evaluating', needs: 'GST filing', eta: '10-Dec-26', update: 'Quote shared' }])
  })
})

describe('social agitation', () => {
  it('maps each brand row and skips rows with no brand name', () => {
    expect(data.social).toEqual([
      {
        brand: 'Omega Cafe',
        outlets: '6',
        problem: 'Aggregator payouts do not match',
        offer: 'Daily payout recon',
        howReached: 'LinkedIn DM',
        pendingAt: 'Founder reply',
        lastUpdate: 'DM sent 2 Dec',
        status: 'Reached out',
        handle: '@omega_founder',
        platform: 'LinkedIn',
        postUrl: 'https://example.com/post/1',
        city: 'Bengaluru',
        verdict: 'Good fit',
        verdictConf: 'High',
        dripChannel: 'LinkedIn',
        dripDue: '5-Dec-26',
        inMainCrm: 'No',
        postDate: '1-Dec-26',
        addedOn: '2-Dec-26',
      },
    ])
  })

  it('gives an empty list when the tab is missing', () => {
    expect(crmFromSheet({ leads: TABS.leads, partners: [], sentiment: [], nonRestaurant: [] }, NOW).social).toEqual([])
  })
})
