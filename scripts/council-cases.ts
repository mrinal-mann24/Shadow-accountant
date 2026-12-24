/*
 * Fixed council cases (an eval set). READ ONLY: no database reads or writes, only model calls.
 * Each case is one new message with a hand-made context; both council models vote and the combined decision is
 * checked against the expected one. Costs two model calls per case.
 *
 * Run by a human, from the repo root:
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/council-cases.ts
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/council-cases.ts --only invoice
 *
 * Cases come from real tickets the council got wrong (client details changed).
 */
import { breakClientReopenTie, breakTeamReplyTie, combineVotes, validateVote } from '@/lib/council/decide'
import { buildCouncilPrompt } from '@/lib/council/prompt'
import type { CouncilContext, ContextMessage, Decision } from '@/lib/council/types'
import { askModel, withOneRetry } from '@/lib/council/vote'

/** Optional wording check on the title and summary of the vote that supplies them. Returns a problem, or null. */
type WordingCheck = (title: string, summary: string) => string | null
type Case = { name: string; ctx: CouncilContext; expect: Decision; target?: string; wording?: WordingCheck }

const msg = (id: string, at: string, direction: 'incoming' | 'outgoing', body: string): ContextMessage => ({
  id,
  at,
  sender: direction === 'incoming' ? 'Client' : 'Accountant',
  direction,
  body,
})

// AJ Metalware, 24 Nov 2026 (client name changed). The 11:57 request opened T1; T2 is another buyer's invoice.
const FIRST = msg(
  'm1',
  '2026-11-24T06:27:56Z',
  'incoming',
  'Vechile no   DL01LAJ2438\n\nWeight   1883.400 kgs\n\nRate  180/- per kgs\n\ns.s utensils m    item name\n\n73239390  hsn code\n  make sale invoice name of shri sai ram steels',
)
const CHASE = msg('m2', '2026-11-24T06:48:45Z', 'incoming', 'please make sale invoice')
const OTHER = msg('m3', '2026-11-24T07:16:59Z', 'incoming', 'Vechile no DL01LQ9409\nWeight 1876.700\nRate 180/- per kgs\ns.s utensils\nmake sale invoice name of jai maa jhandewali')
const REPLY = msg('m4', '2026-11-24T08:20:59Z', 'outgoing', 'Will share this in sometime')
const T1 = {
  id: 't1',
  title: 'Sale invoice for Shri Sai Ram Steels, 1883.4 kg at Rs 180/kg',
  summary: 'Client asked for a sale invoice to Shri Sai Ram Steels: vehicle DL01LAJ2438, 1883.4 kg at Rs 180/kg, SS utensils, HSN 73239390, and chased it once.',
  last_message_at: CHASE.at,
}
const T2 = {
  id: 't2',
  title: 'Sale invoice for Jai Maa Jhandewali, 1876.7 kg at Rs 180/kg',
  summary: 'Client asked for a sale invoice to Jai Maa Jhandewali: vehicle DL01LQ9409, 1876.7 kg at Rs 180/kg. Team said they will share it in some time.',
  last_message_at: REPLY.at,
}
// 25 Nov: today's trip on yesterday's vehicle, sent without a party name; it opened t3.
const TODAY = msg('m5', '2026-11-25T03:51:56Z', 'incoming', 'Vechile no   DL01LQ9409\n\n\nWeight   1896.400\n\nRate  180/- per kgs\n\ns.s utensils m    item name\n\n73239390  hsn code')
const T3 = {
  id: 't3',
  title: 'Sale invoice for 1896.4 kg at Rs 180/kg, vehicle DL01LQ9409',
  summary: 'Client sent sale invoice details: vehicle DL01LQ9409, 1896.4 kg at Rs 180/kg, SS utensils, HSN 73239390.',
  last_message_at: TODAY.at,
}
const callCtx = (
  body: string,
  open: CouncilContext['open'],
  recent: ContextMessage[] = [],
  at = '2026-12-24T11:49:44Z',
): CouncilContext => ({
  clientName: 'Bakery',
  message: msg('k1', at, 'incoming', body),
  recent,
  open,
  recentlyClosed: [],
})
const base = (message: ContextMessage): CouncilContext => ({
  clientName: 'Metal Traders',
  message,
  recent: [FIRST, CHASE, OTHER, REPLY],
  open: [T1, T2],
  recentlyClosed: [],
})

// Azam, 24 Nov 2026 (client name changed). Our team asked for 8 years of bank statements (TB), PTRC login (TP) and a
// vendor list sorted into purchase or expense (TV). The client answered with a bare Drive folder link, then "for bank
// statements seperate folders" 47 seconds later. Both models said "continue" but on different tickets, so the link was
// dropped; the AI also read the second line as an instruction to us. The link delivers the statements: TB should close.
const ASK_BANK = msg('a1', '2026-11-24T05:39:08Z', 'outgoing', 'Hi Sir, Request you to please share the bank statements for all 8 years.')
const ASK_PTRC = msg('a2', '2026-11-24T05:43:31Z', 'outgoing', 'Sir, just following up on the PTRC login credentials. Could you please share them?')
const GST_INFO = msg('a3', '2026-11-24T10:14:14Z', 'outgoing', 'Please go through this for GST refund, the company is not eligible to claim GST refund and can only use it against GST payment')
const ASK_VENDOR = msg(
  'a4',
  '2026-11-24T12:47:34Z',
  'outgoing',
  'Hello sir, Please find attached the vendor list. Could you kindly review it and categorize each vendor as either a Purchase Vendor or an Expense Vendor? Thank you!',
)
const LINK = msg('a5', '2026-11-24T13:08:54Z', 'incoming', 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?usp=sharing')
const SEPARATE = msg('a6', '2026-11-24T13:09:41Z', 'incoming', 'for bank statements seperate folders')
const TB = {
  id: 'tb',
  title: 'Bank statements for all 8 years requested',
  summary: 'Our team asked the client to share bank statements for all 8 years.',
  last_message_at: ASK_BANK.at,
}
const TP = {
  id: 'tp',
  title: 'PTRC login credentials pending from client',
  summary: 'Our team followed up with the client for the PTRC login credentials.',
  last_message_at: ASK_PTRC.at,
}
const TV = {
  id: 'tv',
  title: 'Vendor list: categorise each vendor as purchase or expense',
  summary: 'Our team shared the vendor list and asked the client to mark each vendor as a Purchase Vendor or an Expense Vendor.',
  last_message_at: ASK_VENDOR.at,
}

const CASES: Case[] = [
  {
    name: 'client delivery: a Drive link right after our bank statement request, "for bank statements" next -> close tb',
    ctx: {
      clientName: 'Steel Works',
      message: LINK,
      recent: [ASK_BANK, ASK_PTRC, GST_INFO, ASK_VENDOR],
      following: [SEPARATE],
      open: [TB, TP, TV],
      recentlyClosed: [],
    },
    expect: 'close',
    target: 'tb',
  },
  {
    name: 'client delivery: "for bank statements seperate folders" after the link closed tb -> no_action',
    ctx: {
      clientName: 'Steel Works',
      message: SEPARATE,
      recent: [ASK_BANK, ASK_PTRC, GST_INFO, ASK_VENDOR, LINK],
      open: [TP, TV],
      recentlyClosed: [{ ...TB, summary: 'The client shared the bank statements in a Google Drive folder.', closed_at: LINK.at }],
    },
    expect: 'no_action',
  },
  {
    // Same day, 7:50 pm: the client sent the categorised vendor sheet. The AI kept TV open because the client also told
    // us how to set sub categories, which is our next piece of work, not something still owed by the client.
    name: 'client delivery: the categorised vendor sheet we asked for, with notes for our next step -> close tv',
    ctx: {
      clientName: 'Steel Works',
      message: msg(
        'a7',
        '2026-11-24T14:20:19Z',
        'incoming',
        'Hi, I have manually organised the Vendor Master sheet and saved it in the DATA folder on Drive (Vendor_Master_Categorised.xlsx). Please note how the columns work: 1. Categories: Purchase or expense. 2. Sub Category: Assets, Consumables or Purchase of Stock. This depends on the line item in each bill, not on the vendor name. Please check the line items of every bill and set the Sub Category accordingly. 3. Inventory: items under Purchase of Stock and Assets must be added to inventory. Consumables are booked as expense and are not added to inventory.',
      ),
      recent: [ASK_BANK, ASK_PTRC, GST_INFO, ASK_VENDOR, LINK, SEPARATE],
      open: [TP, TV],
      recentlyClosed: [{ ...TB, summary: 'The client shared the bank statements in a Google Drive folder.', closed_at: LINK.at }],
    },
    expect: 'close',
    target: 'tv',
  },
  {
    // Guard for the rule above: only part of what we asked for arrived, so the ticket stays open.
    name: 'client delivery: only 5 of the 8 years, rest tomorrow -> continue tb',
    ctx: {
      clientName: 'Steel Works',
      message: msg('a8', '2026-11-24T13:10:00Z', 'incoming', 'sharing bank statements for 2019 to 2023 here, will send the remaining years tomorrow https://drive.google.com/drive/folders/1ZyXwVuTsRqPoNmLkJiHgFeDcBa'),
      recent: [ASK_BANK, ASK_PTRC, GST_INFO, ASK_VENDOR],
      open: [TB, TP, TV],
      recentlyClosed: [],
    },
    expect: 'continue',
    target: 'tb',
  },
  {
    name: 'invoice: same vehicle and buyer, new weight, no word of a correction -> new',
    ctx: base(
      msg(
        'n1',
        '2026-11-24T10:30:09Z',
        'incoming',
        'Vechile no   DL01LAJ2438\n\nWeight   1914.800 kgs\n\nRate  180/- per kgs\n\ns.s utensils m    item name\n\n73239390  hsn code\n MAKE SALE INVOICE NAME OF SHRI SAI RAM STEELS',
      ),
    ),
    expect: 'new',
  },
  {
    name: 'invoice: a new buyer and vehicle while others are open -> new',
    ctx: base(msg('n2', '2026-11-24T10:40:00Z', 'incoming', 'Vehicle no HR55AB1234\nWeight 1650 kgs\nRate 182 per kg\nmake sale invoice name of Balaji Metals')),
    expect: 'new',
  },
  {
    name: 'invoice: a new trip for the same buyer and vehicle after the first ticket closed -> new',
    ctx: {
      ...base(msg('n7', '2026-11-25T05:30:00Z', 'incoming', 'Vechile no DL01LAJ2438\nWeight 1914.800 kgs\nRate 180/- per kgs\ns.s utensils\nmake sale invoice name of shri sai ram steels')),
      open: [T2],
      recentlyClosed: [{ ...T1, closed_at: '2026-11-24T11:00:00Z' }],
    },
    expect: 'new',
  },
  {
    name: 'invoice: the client corrects the earlier weight -> continue t1',
    ctx: base(msg('n3', '2026-11-24T10:45:00Z', 'incoming', 'Shri Sai Ram Steels invoice: weight is 1914.800 not 1883.400, please correct it')),
    expect: 'continue',
    target: 't1',
  },
  {
    name: 'invoice: a chase without new details -> continue',
    ctx: base(msg('n4', '2026-11-24T10:50:00Z', 'incoming', 'please make the shri sai ram steels sale invoice fast')),
    expect: 'continue',
    target: 't1',
  },
  {
    name: 'invoice: the team shares the invoice -> close t2',
    ctx: base(msg('n5', '2026-11-24T11:00:00Z', 'outgoing', 'Sir, sale invoice for Jai Maa Jhandewali (1876.7 kg) is attached and shared.')),
    expect: 'close',
    target: 't2',
  },
  {
    name: 'invoice: a plain "ok thanks" -> no_action',
    ctx: base(msg('n6', '2026-11-24T11:05:00Z', 'incoming', 'ok thanks')),
    expect: 'no_action',
  },
  {
    // AJ Metalware, 25 Nov 2026: details at 9:21:56 opened t3, the party name followed 10 seconds later. The summary said
    // the client "provided the missing party name", which read as a change to yesterday's invoice on the same vehicle (t2).
    name: 'invoice: party name 10 seconds after the details -> continue t3, party in title, no "missing"',
    ctx: {
      clientName: 'Metal Traders',
      message: msg('n7', '2026-11-25T03:52:06Z', 'incoming', 'Make sale invoice name of Eiffel kitchen ware'),
      recent: [OTHER, REPLY, TODAY],
      open: [T2, T3],
      recentlyClosed: [],
    },
    expect: 'continue',
    target: 't3',
    wording: (title, summary) => {
      if (!/eiffel/i.test(title)) return `title has no party name: "${title}"`
      if (/missing|provided later|later provided|correct|revis/i.test(summary)) return `summary reads like a change: "${summary}"`
      return null
    },
  },
  {
    // Forelife, 25 Nov 2026 (names changed): our team sent the signed PDF with no caption. va-bot now stores it as
    // "[File shared: <name>]"; before, nothing was stored and the ticket stayed "pending".
    name: 'document: our caption-less PDF delivers the promised file -> close t4, times in IST',
    ctx: {
      clientName: 'Health Systems',
      message: msg('n8', '2026-11-25T07:30:00Z', 'outgoing', '[File shared: ICICI letter Signed.pdf]'),
      recent: [
        msg('m6', '2026-11-25T06:45:19Z', 'outgoing', 'I will affix your DSC and share it with you in 30 minutes.'),
        msg('m7', '2026-11-25T06:45:30Z', 'incoming', 'thanks. it also needs to be in our letterhead format'),
        msg('m8', '2026-11-25T06:45:33Z', 'incoming', 'share pdf.'),
        msg('m9', '2026-11-25T06:45:42Z', 'outgoing', 'ok sir'),
      ],
      open: [
        {
          id: 't4',
          title: 'DSC-signed ICICI letter on letterhead as PDF',
          summary: 'Client asked for the ICICI letter with their DSC affixed, on their letterhead, as a PDF. Our team promised it within 30 minutes.',
          last_message_at: '2026-11-25T06:45:42Z',
        },
      ],
      recentlyClosed: [],
    },
    expect: 'close',
    target: 't4',
    wording: (_title, summary) => (/\b0?6:45\b|\bUTC\b/i.test(summary) ? `summary quotes a UTC time: "${summary}"` : null),
  },
  // AJ Metalware, Nyutech and KRRD, Dec 2026 (names changed): finished work stayed open because a model waited for the
  // client to confirm, and the summary then said so to the next vote. "delivered:" must close, "not finished:" must not.
  {
    name: 'delivered: our invoice PDF, no caption, summary says it waits for the client to confirm -> close d1',
    ctx: {
      clientName: 'Metal Traders',
      message: msg('p1', '2026-12-10T09:13:00Z', 'outgoing', '[File shared: Sales_264_26-27.pdf]'),
      recent: [
        msg('p2', '2026-12-10T08:20:00Z', 'incoming', 'Vechile no DL01LQ9409\nWeight 1902.300\nRate 180/- per kgs\ns.s utensils\nmake sale invoice name of jai maa jhandewali'),
        msg('p3', '2026-12-10T08:31:00Z', 'outgoing', 'ok sir'),
      ],
      open: [
        {
          id: 'd1',
          title: 'Sale invoice for Jai Maa Jhandewali, 1902.3 kg, DL01LQ9409',
          summary: 'Client asked for a sale invoice to Jai Maa Jhandewali: vehicle DL01LQ9409, 1902.3 kg at Rs 180/kg. The team acknowledged. Like the other invoice tickets, it stays open until the client confirms the invoice.',
          last_message_at: '2026-12-10T08:31:00Z',
        },
      ],
      recentlyClosed: [],
    },
    expect: 'close',
    target: 'd1',
  },
  {
    name: 'delivered: the corrected invoice after the client pointed out a mistake -> close d2',
    ctx: {
      clientName: 'Tech Works',
      message: msg('p4', '2026-12-17T10:31:00Z', 'outgoing', '[File shared: Invoice_118_revised.pdf] Revised invoice'),
      recent: [
        msg('p5', '2026-12-17T09:40:00Z', 'outgoing', '[File shared: Invoice_118.pdf]'),
        msg('p6', '2026-12-17T10:02:00Z', 'incoming', 'PO number is wrong, please correct it to 4471 and resend'),
        msg('p7', '2026-12-17T10:05:00Z', 'outgoing', 'Sure sir'),
      ],
      open: [
        {
          id: 'd2',
          title: 'Invoice 118: correct the PO number',
          summary: 'Client asked for invoice 118. The team shared it and the client asked to correct the PO number to 4471 and resend.',
          last_message_at: '2026-12-17T10:05:00Z',
        },
      ],
      recentlyClosed: [],
    },
    expect: 'close',
    target: 'd2',
  },
  {
    name: 'delivered: "GSTR-3B filed" is the only thing the ticket asks for -> close d3',
    ctx: {
      clientName: 'Decor House',
      message: msg('p8', '2026-12-18T11:42:00Z', 'outgoing', 'Filed'),
      recent: [msg('p9', '2026-12-18T11:20:00Z', 'incoming', 'Please file GSTR-3B for November today')],
      open: [
        {
          id: 'd3',
          title: 'File GSTR-3B for November',
          summary: 'Client asked the team to file GSTR-3B for November today.',
          last_message_at: '2026-12-18T11:20:00Z',
        },
      ],
      recentlyClosed: [],
    },
    expect: 'close',
    target: 'd3',
  },
  {
    name: 'not finished: a draft sent for the client to check before filing -> continue d4',
    ctx: {
      clientName: 'Decor House',
      message: msg('p10', '2026-12-18T11:42:00Z', 'outgoing', '[File shared: GSTR3B_Nov_working.xlsx] Please check and confirm, we will file after your approval'),
      recent: [msg('p11', '2026-12-18T09:20:00Z', 'incoming', 'Please file GSTR-3B for November')],
      open: [
        {
          id: 'd4',
          title: 'File GSTR-3B for November',
          summary: 'Client asked the team to file GSTR-3B for November.',
          last_message_at: '2026-12-18T09:20:00Z',
        },
      ],
      recentlyClosed: [],
    },
    expect: 'continue',
    target: 'd4',
  },
  {
    name: 'not finished: one of the two invoices asked for is shared -> continue d5',
    ctx: {
      clientName: 'Metal Traders',
      message: msg('p12', '2026-12-16T09:27:00Z', 'outgoing', '[File shared: Sales_Balaji_Metals_269.pdf]'),
      recent: [msg('p13', '2026-12-16T08:20:00Z', 'incoming', 'make 2 sale invoices, Balaji Metals 1650 kgs and Shri Sai Ram Steels 1883 kgs, rate 180')],
      open: [
        {
          id: 'd5',
          title: 'Sale invoices for Balaji Metals and Shri Sai Ram Steels',
          summary: 'Client asked for two sale invoices: Balaji Metals, 1650 kg, and Shri Sai Ram Steels, 1883 kg, both at Rs 180/kg.',
          last_message_at: '2026-12-16T08:20:00Z',
        },
      ],
      recentlyClosed: [],
    },
    expect: 'continue',
    target: 'd5',
  },
  {
    name: 'not finished: the team says it will do it -> continue d6',
    ctx: {
      clientName: 'Decor House',
      message: msg('p14', '2026-12-15T10:48:00Z', 'outgoing', 'Checked sir, will correct the entries and share the report by evening'),
      recent: [msg('p15', '2026-12-15T10:20:00Z', 'incoming', 'Stock is showing negative in the report, please correct')],
      open: [
        {
          id: 'd6',
          title: 'Negative stock in the report',
          summary: 'Client said the report shows negative stock and asked the team to correct it.',
          last_message_at: '2026-12-15T10:20:00Z',
        },
      ],
      recentlyClosed: [],
    },
    expect: 'continue',
    target: 'd6',
  },
  {
    // Navaekadhasi, 21 Dec 2026 (names changed): the statement is an input for work we still owe.
    name: 'not finished: the client sends the bank statement we need for their reconciliation -> continue d7',
    ctx: {
      clientName: 'Parlour Group',
      message: msg('p16', '2026-12-21T08:31:00Z', 'incoming', '[File shared: DetailedStatement_Dec.pdf]'),
      recent: [
        msg('p17', '2026-12-21T07:10:00Z', 'incoming', 'Please do the date wise sale reconciliation with bank for all parlours from 1 Dec'),
        msg('p18', '2026-12-21T08:29:00Z', 'outgoing', 'Please share the bank statement from 1st Dec'),
      ],
      open: [
        {
          id: 'd7',
          title: 'Datewise sale reconciliation with bank from 1 Dec, per parlour',
          summary: 'Client asked for a date wise sale reconciliation with the bank for all parlours from 1 Dec. Our team asked for the bank statement.',
          last_message_at: '2026-12-21T08:29:00Z',
        },
      ],
      recentlyClosed: [],
    },
    expect: 'continue',
    target: 'd7',
  },
  // specs/call-requests.md. Raw votes only: the job's keepCallRequest safety net is not applied here.
  {
    name: 'call request: "U r available for call" with no open ticket opens one',
    ctx: callCtx('U r available for call', [], [msg('k0', '2026-12-24T11:49:39Z', 'incoming', 'Hi Asha')]),
    expect: 'new',
  },
  {
    name: 'call request: "Please call . Need to understand a few things" opens one',
    ctx: callCtx('Please call . Need to understand a few things', []),
    expect: 'new',
  },
  {
    name: 'call request: "Call me please" right after an invoice request joins that ticket',
    ctx: callCtx('Call me please', [T1], [FIRST, CHASE], '2026-11-24T06:52:00Z'),
    expect: 'continue',
    target: 't1',
  },
  { name: 'call request: "Will call you soon" is not a request', ctx: callCtx('Will call you soon', []), expect: 'no_action' },
  { name: 'call request: a greeting stays no_action', ctx: callCtx('Hi Asha', []), expect: 'no_action' },
]

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const oi = args.indexOf('--only')
  const only = oi >= 0 ? (args[oi + 1] ?? '').toLowerCase() : ''
  const cases = CASES.filter((c) => !only || c.name.toLowerCase().includes(only))
  let pass = 0
  for (const c of cases) {
    const prompt = buildCouncilPrompt(c.ctx)
    const [ra, rb] = await Promise.all([withOneRetry(() => askModel('A', prompt)), withOneRetry(() => askModel('B', prompt))])
    const a = validateVote(ra.vote, c.ctx)
    const b = validateVote(rb.vote, c.ctx)
    // Same tie-breaks as the job. The cases carry no ticket direction, so every open ticket counts as waiting on us.
    const waiting = c.ctx.open.map((t) => ({ ...t, last_message_direction: 'incoming' }))
    const combined = combineVotes(a, b)
    const final = c.ctx.message.direction === 'outgoing' ? breakTeamReplyTie(combined, a, b, waiting) : breakClientReopenTie(combined, a, b)
    const decisionOk = final.decision === c.expect && (!c.target || final.targetConversationId === c.target)
    const shown = final.source === 'A' ? ra.vote : final.source === 'B' ? rb.vote : null
    const wordingProblem = c.wording && shown ? c.wording(shown.title, shown.summary) : null
    const ok = decisionOk && !wordingProblem
    if (ok) pass++
    console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}`)
    console.log(`     A ${ra.model}: ${ra.vote.decision} ${ra.vote.target_conversation_id ?? ''} | B ${rb.model}: ${rb.vote.decision} ${rb.vote.target_conversation_id ?? ''} | final ${final.decision} ${final.targetConversationId ?? ''}`)
    if (c.wording && shown) console.log(`     title: ${shown.title}\n     summary: ${shown.summary}`)
    if (wordingProblem) console.log(`     wording: ${wordingProblem}`)
    if (!decisionOk) console.log(`     A: ${ra.vote.reasoning}\n     B: ${rb.vote.reasoning}`)
  }
  console.log(`\n${pass}/${cases.length} passed`)
  if (pass !== cases.length) process.exit(1)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
