import { describe, expect, it } from 'vitest'
import { MAX_INTENT_CHARS, clientReplyIntent, keepsTurnAfter, clientOnlyInforms, teamAskedClient, type ClientReplyIntent } from './reply-intent'

// Eval set: real-style client messages from Indian SMB WhatsApp groups (English, Hinglish, a little Hindi).
// Each row: [message, expected intent, why]. Tricky negatives are the reason this set exists: a wrong 'ack' or
// 'promise' hides a client who is waiting on us, so every doubtful case must stay needs_reply.
const EVAL: [string, ClientReplyIntent, string][] = [
  // ack
  ['Done', 'ack', 'bare done'],
  ['Done 👍', 'ack', 'done with an ack emoji'],
  ['Sure', 'ack', 'bare sure'],
  ['Yes', 'ack', 'answer to our yes/no question'],
  ['ok thanks', 'ack', 'lower case'],
  ['OK!!!', 'ack', 'upper case and punctuation'],
  ['Ok sir.', 'ack', 'trailing dot'],
  ['Okay noted...', 'ack', 'trailing dots'],
  ['Thank you so much sir 🙏', 'ack', 'thanks with emoji'],
  ['Received with thanks', 'ack', 'received'],
  ['Noted with thanks', 'ack', 'noted'],
  ['Got it', 'ack', 'got it'],
  ['Acknowledged', 'ack', 'acknowledged'],
  ['Payment done', 'ack', 'client paid'],
  ['Shared already', 'ack', 'client says it was already sent'],
  ['I have sent it already', 'ack', 'completion with fillers'],
  ['Done from my side', 'ack', 'completion with fillers'],
  ['haan ji', 'ack', 'Hinglish yes'],
  ['Theek hai sir', 'ack', 'Hinglish ok'],
  ['payment kar diya', 'ack', 'Hinglish paid'],
  ['ho gaya sir', 'ack', 'Hinglish done'],
  ['ठीक है जी', 'ack', 'Hindi ok'],
  ['👍', 'ack', 'emoji only'],
  ['🙏🏻🙏🏻', 'ack', 'emoji with skin tone'],
  ['✅', 'ack', 'tick emoji'],
  ['Hmm', 'ack', 'hmm'],
  ['Thanks for the update', 'ack', 'thanks for an update'],

  // promise
  ['I can share this by Dec10th', 'promise', 'can + verb + by date'],
  ['Will be cleared tomorrow', 'promise', 'will + tomorrow'],
  ['We will update you asap.', 'promise', 'will + asap'],
  ['Apologies for the delay. On it. Will be done today', 'promise', 'apology then on it'],
  ['Sure, will do', 'promise', 'will do'],
  ["I'll send by evening", 'promise', 'contracted future'],
  ['Will check and revert', 'promise', 'will check'],
  ['On it, will be done today', 'promise', 'on it'],
  ['Kal tak bhej dunga', 'promise', 'Hinglish future'],
  ['Kar denge sir', 'promise', 'Hinglish future plural'],
  ['Payment aaj ho jayega', 'promise', 'Hinglish passive future'],
  ['Check karke bataunga', 'promise', 'Hinglish promise starting with an English verb'],
  ['Tomorrow sir', 'promise', 'bare time answer'],
  ['By Monday', 'promise', 'bare weekday answer'],
  ['Will share in some time', 'promise', 'in some time'],
  ['Checking', 'promise', 'client checking on their side'],
  ['Shall send the bank statements by 15th', 'promise', 'shall + by date'],

  // needs_reply: questions
  ['Done?', 'needs_reply', 'question mark'],
  ['ok but why is GST different', 'needs_reply', 'why, no question mark'],
  ['will you share the report', 'needs_reply', 'question without question mark'],
  ['Ok, can you share the GST working', 'needs_reply', 'can you mid-sentence'],
  ['Is it done', 'needs_reply', 'aux + pronoun lead'],
  ['When will it be filed', 'needs_reply', 'when lead'],
  ['Payment kab tak hoga', 'needs_reply', 'Hinglish kab'],
  ['GST kitna bharna hai', 'needs_reply', 'Hinglish kitna'],
  ['Any update', 'needs_reply', 'chasing us'],
  ['❓', 'needs_reply', 'question emoji'],
  // needs_reply: requests
  ['Please add me', 'needs_reply', 'please'],
  ['Yes please send', 'needs_reply', 'yes + please'],
  ['Send the invoice', 'needs_reply', 'imperative'],
  ['Ok sir share the ledger', 'needs_reply', 'imperative after ok sir'],
  ['Bhej do', 'needs_reply', 'Hinglish request'],
  ['Kindly check', 'needs_reply', 'kindly'],
  ['Call me tomorrow', 'needs_reply', 'request with a time'],
  ['Need the TDS challan today', 'needs_reply', 'need + time'],
  // needs_reply: something is wrong or still open
  ['Not done yet', 'needs_reply', 'negation'],
  ['Will share but GST login is not working', 'needs_reply', 'promise with a problem'],
  ['Still waiting', 'needs_reply', 'still'],
  ['Payment failed', 'needs_reply', 'failure'],
  ['Abhi tak nahi aaya', 'needs_reply', 'Hinglish not received'],
  ['Tomorrow is the deadline', 'needs_reply', 'deadline, not a promise'],
  // needs_reply: anything else
  ['[File shared: Bank statement Nov.pdf]', 'needs_reply', 'file must be reviewed'],
  ['[File shared: invoice.pdf] ok', 'needs_reply', 'file with an ok caption'],
  ['Hello sir', 'needs_reply', 'greeting can be a nudge'],
  ['Good morning', 'needs_reply', 'greeting'],
  ['Sir', 'needs_reply', 'filler only'],
  ['Payment', 'needs_reply', 'filler only'],
  ['😡', 'needs_reply', 'angry emoji'],
  ['Ok 😡', 'needs_reply', 'ok with an angry emoji'],
  ['...', 'needs_reply', 'punctuation only'],
  ['', 'needs_reply', 'empty'],
  ['Bank statement shared', 'needs_reply', 'a document arrived: the team must review it'],
  ['GST number is 27ABCDE1234F1Z5', 'needs_reply', 'new information'],
  ['Meeting today at 4', 'needs_reply', 'time with new information'],
  [`Will share tomorrow. ${'Also the rent agreement changed and the new landlord details are attached in the mail. '.repeat(2)}`, 'needs_reply', 'too long'],
  // needs_reply: a promise with a second point (the promise must be the whole message)
  ['ok will send. also add the Dec invoice to books', 'needs_reply', 'promise, then a request'],
  ['Ok will do. Our GST password changed', 'needs_reply', 'promise, then new information'],
  ['Sir GST password changed, will share tomorrow', 'needs_reply', 'new information, then a promise'],
  ['ok i will send the invoice 4521 today. Meanwhile pass the entry', 'needs_reply', 'promise, then meanwhile a request'],
  ['Sir we will pay tomorrow, deduct TDS', 'needs_reply', 'promise, then an instruction'],
  ['will share by 10th and then close books', 'needs_reply', 'promise and then an instruction'],
  ['kal tak ho jayega aap dekh lo', 'needs_reply', 'Hinglish promise, then a request'],
  ['Will send 😡', 'needs_reply', 'promise with an angry emoji'],
  // needs_reply: va-bot placeholders for non-text messages
  ['[Voice note]', 'needs_reply', 'voice note must be heard'],
  ['[Image]', 'needs_reply', 'image must be seen'],
  ['[Location]', 'needs_reply', 'location placeholder'],
]

describe('clientReplyIntent eval set', () => {
  it('has at least 40 cases with every intent covered', () => {
    expect(EVAL.length).toBeGreaterThanOrEqual(40)
    for (const intent of ['ack', 'promise', 'needs_reply'] as const) {
      expect(EVAL.filter(([, e]) => e === intent).length).toBeGreaterThan(5)
    }
  })

  it.each(EVAL)('%j is %s (%s)', (body, expected) => {
    expect(clientReplyIntent(body)).toBe(expected)
  })
})

describe('clientReplyIntent edges', () => {
  it('treats null and undefined as needs_reply', () => {
    expect(clientReplyIntent(null)).toBe('needs_reply')
    expect(clientReplyIntent(undefined)).toBe('needs_reply')
  })

  it('applies the length limit to an otherwise clear promise', () => {
    const short = 'Will share tomorrow'
    expect(clientReplyIntent(short)).toBe('promise')
    expect(clientReplyIntent(`${short} ${'x'.repeat(MAX_INTENT_CHARS)}`)).toBe('needs_reply')
  })

  it('a promise over several sentences stays a promise when each part is an ack, courtesy or promise', () => {
    expect(clientReplyIntent('Ok sir. Will share the bank statement by 15th')).toBe('promise')
    expect(clientReplyIntent('Sorry sir, will send today')).toBe('promise')
    expect(clientReplyIntent('Will send.\nThanks')).toBe('promise')
    expect(clientReplyIntent('Will send. Pay the bill')).toBe('needs_reply')
  })

  it('ignores case, extra spaces and curly apostrophes', () => {
    expect(clientReplyIntent('  DONE   SIR  ')).toBe('ack')
    expect(clientReplyIntent('We’ll send it')).toBe('promise')
  })
})

describe('keepsTurnAfter (a bare yes to our question is an answer)', () => {
  const ASKS = [
    'Shall we file GSTR-1 for Nov?',
    'Please confirm the TDS amount',
    'Should we go ahead with the payment',
    'Kindly approve the draft',
    'Let us know once done',
    'Pls share the bank statement',
  ]
  const APPROVALS = ['Yes', 'Ok', 'haan', 'ji', 'theek hai', 'ठीक है', 'Sure', 'go ahead', '👍', 'Okay sir', 'Approved']
  const CLOSING = ['Thanks', 'Done', 'Received', 'Noted', 'Got it', 'ho gaya sir', 'Ok thanks']

  it('detects our question or request', () => {
    for (const ask of ASKS) expect(teamAskedClient(ask)).toBe(true)
    expect(teamAskedClient('GSTR-3B filed, ARN attached')).toBe(false)
    expect(teamAskedClient(null)).toBe(false)
  })

  it.each(APPROVALS)('%j after our question needs a reply (moves the turn to us)', (body) => {
    for (const ask of ASKS) expect(keepsTurnAfter(ask, body)).toBe(false)
  })

  it.each(CLOSING)('%j after our question keeps the turn', (body) => {
    for (const ask of ASKS) expect(keepsTurnAfter(ask, body)).toBe(true)
  })

  it('a promise after our question keeps the turn', () => {
    expect(keepsTurnAfter('Please share the bank statement', 'Will share by Friday')).toBe(true)
    expect(keepsTurnAfter('Please share the bank statement', 'kal tak bhej dunga')).toBe(true)
  })

  it('after a team message that asks nothing, or no team message, any ack or promise keeps the turn', () => {
    for (const prev of ['GSTR-3B filed, ARN attached', null]) {
      expect(keepsTurnAfter(prev, 'Yes')).toBe(true)
      expect(keepsTurnAfter(prev, 'Ok')).toBe(true)
      expect(keepsTurnAfter(prev, 'Will share tomorrow')).toBe(true)
    }
  })

  it('needs_reply never keeps the turn', () => {
    expect(keepsTurnAfter(null, 'Why is GST different')).toBe(false)
    expect(keepsTurnAfter('GSTR-3B filed', '[Image]')).toBe(false)
  })
})

describe('clientOnlyInforms: nobody is waiting for an answer (Teams cards only)', () => {
  it.each([
    '[File shared: 3AD1.jpg]',
    '[File shared: a.jpg] [File shared: b.pdf]',
    '[File shared: x.jpg] Rs.3240/- trfd towards MSME invoice pymt.',
    '[File shared: working.xlsx] credit note',
    'https://drive.google.com/file/d/1Qkz/view?usp=drive_link @919800000001 HDFC Credit Card Statement',
    'Ok will check with staff',
    'Ok will try',
    'Processed today',
    'Documents sent via email to @919800000001 and @919800000002',
    'Will share by Friday',
  ])('informs: %s', (body) => expect(clientOnlyInforms(body)).toBe(true))

  it.each([
    '',
    null,
    'Yes',
    '[Voice note]',
    '[File shared: a.jpg] Good afternoon Sir. Kindly do the needful.',
    '[File shared: a.pdf] Invoice for Amanda, should i share or you will share?',
    '[File shared: a.jpg] Post this entry',
    '[File shared: a.pdf] GST notice',
    '[File shared: GST_demand_notice.pdf]',
    '[File shared: a.pdf] Create e-way bill today',
    '[File shared: a.xlsx] Salary to be processed today',
    '[File shared: a.xlsx] Payment to be done by today',
    'Payment to be done by today',
    '[File shared: a.pdf] Income tax intimation',
    '[File shared: a.pdf] TDS certificate awaited',
    '[File shared: a.pdf] amount mismatch',
    '[File shared: a.pdf] Approved',
    'https://meet.google.com/abc-defg-hij',
    'Please file the 3b to avoid the penalty',
    'Make sale invoice name of shri sai ram steel',
    'A commitment charge has been debited again',
    'We will move to another accountant',
    'We will stop the service from January',
    'Haven’t rec the link yet',
    'Will send. Also add the Dec invoice',
    '?',
    'Because i have few things that i shall need help with',
  ])('needs a reply: %s', (body) => expect(clientOnlyInforms(body)).toBe(false))
})
