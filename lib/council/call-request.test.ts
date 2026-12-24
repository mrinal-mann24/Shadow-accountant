import { describe, expect, it } from 'vitest'
import { asksForCall, CALL_REQUEST_RULE, CALL_REQUEST_TITLE, callRequestVote, keepCallRequest } from './call-request'
import { combineVotes } from './decide'
import type { Vote } from './types'

describe('asksForCall', () => {
  // Wording of real client messages, 24 Nov to 24 Dec 2026 (names and numbers changed).
  it.each([
    'U r available for call',
    'Please call . Need to understand a few things',
    'PLEASE CALL',
    'Call me please',
    'Pl call',
    'Please call me',
    'Can you call us?',
    'Can we connect now',
    'Hi, yes, can we connect at 1.30pm?',
    'Shall we have a call sir',
    '@919800000001 Can we have a quick call?',
    'Can we pls have a quick call today at 2:30 pm.',
    '@919800000001 When can we connect over a call today.',
    'Quick call at 2:30 or 3 pm today? @919800000001 ?',
    'Hi Sir, would 5pm work for you for a quick call',
    '@919800000001 \nPlease let me know your availability for call today to discuss the above mentioned things.',
    'As discussed, let me know your availability for call back sir',
    'Ok, Let me know when we can have a call tomorrow morning for me to understand this better',
    "Let's get on a call to discuss CS next steps",
    "Let's connect tomorrow, anytime after 3 pm",
    "Schedule the call today ma'am",
    'Can schedule a call',
    'Can setup a call with CS',
    'Asha, sorry for the bother, just call back whenever possible',
    '"Please answer the call or at least reply to my message."',
    'Hi All, you folks will help with the board meeting. can we speak at some point today',
    'Sir call karo',
    'ek baar baat karni hai',
    'Can I call you now?',
    'Please call again',
    'pls call immediately',
    'I will not be available tomorrow, please call today',
    'dont delay, please call',
    "Don't understand this, call me",
    'Please call if you have time',
    'You will call me today?',
    'Will you be able to call today?',
    'Give me a call',
    'give us a ring',
    'Call?',
    'Call sir',
    'I need to talk to you',
    'We need a call on this',
    'Waiting for your call',
    'Please call me if you are free',
    'Will you call me today',
    'Can we connect this evening?',
    'I am free for a call at 4',
    'There is an issue with the invoice, please call me',
    'Not able to login please call me',
  ])('asks: %s', (body) => expect(asksForCall(body)).toBe(true))

  it.each([
    '',
    'Will call you soon',
    "Ravi I'll call in half an hour putting kid to sleep",
    'I will call u @919800000001 ji',
    'Low network zone \nI ll call back',
    'On another call. Calling back in 5-10 mins Sir',
    'As discussed over the call, I can create the invoices pls share the original invoices for both of you.',
    'Asha and Ravi both were on call yesterday',
    'They have received the call for pt',
    'We have a call based on the current income how to go about this',
    'please add me to this call. Thanks',
    'pls add me to the call as well',
    'Sir, please connect this eway in tally.',
    'Please connect with the head office and get ITR copies of all and save it in Drive',
    'Ravi from the bank will call you. There is an error in the stamp duty payment. Please speak to him and coordinate',
    'any clarifications pls call me or Asha',
    "Pls don't make us call and ask again and again",
    'No need to call, sorted',
    'Please call the vendor for the invoice',
    "I don't have the Phone today",
    'that is on phone number coming',
    '[File shared: please call me.pdf]',
    'Paid using PhonePe UPI.\nExplore the app now: https://phon.pe/download',
    'I hope you have received the list of requirements. That would help us cover more ground in the call',
    'GST return for October pending',
    'Not available for call today',
    'I will not be available for call',
    'I am not free to talk',
    'We will set up a call with the bank',
    'Ravi will book a call',
    'Can we connect this to the ledger',
    'Shall we talk to the CA',
    'please call for the documents from vendor',
    'Sorry I missed your call, will call back',
    'If you have any doubts please call me',
    'I need to talk to my CA',
    'any clarifications, pls call me',
    'We will share it, will call back',
  ])('does not ask: %s', (body) => expect(asksForCall(body)).toBe(false))
})

const vote = (decision: Vote['decision'], target: string | null = null, extra: Partial<Vote> = {}): Vote => ({
  decision, target_conversation_id: target, title: '', summary: '', tag: 'neutral', fault: 'neither',
  client_tone: 'calm', va_tone: 'calm', reasoning: 'r', ...extra,
})
const keep = (a: Vote, b: Vote) => keepCallRequest(combineVotes(a, b), a, b)

it('stays fast on very long or hostile text', () => {
  const started = performance.now()
  for (const s of ['['.repeat(50_000), 'please '.repeat(20_000), 'can we '.repeat(20_000), 'will have '.repeat(15_000)]) asksForCall(s)
  expect(performance.now() - started).toBeLessThan(2000)
})

describe('keepCallRequest', () => {
  it('opens a ticket when both models say no_action', () => {
    expect(keep(vote('no_action'), vote('no_action'))).toEqual({
      decision: 'new', targetConversationId: null, agreed: false, source: 'A', rule: CALL_REQUEST_RULE,
    })
  })

  it('uses the voter that wanted a ticket', () => {
    expect(keep(vote('no_action'), vote('new'))).toMatchObject({ decision: 'new', source: 'B' })
    expect(keep(vote('no_action'), vote('continue', 't2'))).toMatchObject({ decision: 'continue', targetConversationId: 't2', source: 'B' })
    expect(keep(vote('continue', 't1'), vote('continue', 't2'))).toMatchObject({ decision: 'continue', targetConversationId: 't1' })
  })

  it('leaves every other outcome alone', () => {
    expect(keep(vote('continue', 't1'), vote('continue', 't1'))).toMatchObject({ decision: 'continue', rule: 'both agree' })
    expect(keep(vote('new'), vote('new'))).toMatchObject({ decision: 'new', rule: 'both agree' })
  })
})

describe('keepCallRequest on tickets', () => {
  it('a second request joins the call ticket that is already open', () => {
    const open = [{ id: 't1', title: 'GST' }, { id: 't2', title: `${CALL_REQUEST_TITLE} about GST` }]
    expect(keepCallRequest(combineVotes(vote('no_action'), vote('no_action')), vote('no_action'), vote('no_action'), open)).toMatchObject({
      decision: 'continue', targetConversationId: 't2',
    })
  })

  it('never closes the ticket, and uses a reopen or close voter', () => {
    expect(keep(vote('close', 't1'), vote('close', 't1'))).toMatchObject({ decision: 'continue', targetConversationId: 't1' })
    expect(keep(vote('no_action'), vote('close', 't1'))).toMatchObject({ decision: 'continue', targetConversationId: 't1' })
    expect(keep(vote('reopen', 't9'), vote('no_action'))).toMatchObject({ decision: 'reopen', targetConversationId: 't9' })
  })
})

describe('callRequestVote', () => {
  it('gives a plain title when the vote has none of its own', () => {
    expect(callRequestVote(vote('no_action', null, { title: 'Old ticket' }), 'new')).toMatchObject({ title: CALL_REQUEST_TITLE, decision: 'no_action' })
    expect(callRequestVote(vote('new', null, { title: 'Call about GST' }), 'new').title).toBe('Call about GST')
    // An open ticket keeps the summary it has.
    expect(callRequestVote(vote('no_action', null, { summary: 'Chit chat' }), 'continue').summary).toBe('')
  })
})
