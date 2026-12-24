// Is a client asking our team for a call? Pure and deterministic. Spec: specs/call-requests.md.
//
//   yes: "Please call", "Call me", "U r available for call", "Can we connect at 1.30pm?", "call karo"
//   no:  "Will call you soon", "As discussed over call", "Please call the vendor", "On another call"
//
// Used twice: the ticket council makes sure such a message never ends without a ticket (keepCallRequest), and the
// Teams job sends it as an urgent card straight away (lib/teams/notify.ts).
import type { FinalDecision, Vote } from './types'

/** What may follow "call" when the call is with the client; "call the vendor", "call it off" and "call logs" are not. */
const WITH_US =
  '(?= ?$| (?:me|us|you|u|back|bcak|sir|mam|maam|madam|ji|please|pls|plz|now|asap|again|soon|fast|quickly|immediately|urgent|urgently|once|when|whenever|today|tomorrow|tmrw|tonight|at|on|by|in|before|after|around|over|regarding|about|and|or|if|this (?:morning|afternoon|evening|week|weekend)|for (?:a|some|few|this|that|discussion|\\d+)|to (?:discuss|talk|understand|sort|clarify|explain|review|check|close|know|go|get)|with (?:me|us|you|u)|\\d))'
const PLEASE = '(?:please|pls|plz|plss|pl|kindly|can you|can u|could you|could u|would you|will you|will you be able to)'
const GAP = '(?: (?:sir|mam|maam|madam|ji|just|also|quickly|pls|please|give|do|a|me|us|once|urgently)){0,3}'
const SMALL = '(?: (?:a|an|the|one|quick|short|brief|small|zoom|google|meet|teams|video|phone|whatsapp|5|10|15|30|min|mins|minute|minutes))*'
const SET_UP = '(?:have|get|get on|get into|do|set|set up|setup|schedule|arrange|fix|book|plan|hop on|hop onto|jump on|jump into)'

const ASKS: readonly RegExp[] = [
  // "Please call", "Can you call us?", "pls give me a call"
  new RegExp(` ${PLEASE}${GAP} (?:call|ring|phone)${WITH_US}`, 'u'),
  // "Call me please", "just call back whenever possible"
  / (?:call|ring|phone) (?:me|us|back|bcak)(?= |$)/u,
  // "Give me a call", a bare "Call?" or "Call sir"
  / give (?:me|us) (?:a )?(?:quick )?(?:call|ring)(?= |$)/u,
  /^ (?:sir |mam |maam |madam )?call(?: (?:sir|mam|maam|madam|ji|pls|please|plz|now|asap|urgent|urgently))? $/u,
  // "I need to talk to you", "want to speak urgently", "Waiting for your call"
  / (?:need|want|wanted|like) to (?:talk|speak|connect)(?: (?:to|with) (?:you|u|someone|somebody|your team)(?= )|(?= (?:$|now|today|urgent|urgently|asap|about|regarding|over|on call)))/u,
  / waiting for (?:your|ur|a|the) call(?= |$)/u,
  // "Please answer the call"
  / (?:answer|pick|pick up|attend|receive|take) (?:the|my|our) (?:call|calls|phone)(?= |$)/u,
  // "U r available for call", "let me know your availability for a call", "free for a quick call?"
  new RegExp(` (?:available|availability|free|time)(?: \\S+){0,2} (?:for|to|on)${SMALL} (?:call|talk|connect|speak)(?= |$)`, 'u'),
  // "Can we connect now", "When can we have a call", "can we please get on a quick call"
  new RegExp(` (?:can|could|shall|may) (?:we|i)(?: (?:please|pls|plz|all|just|also|quickly))* (?:connect|speak|talk|call)${WITH_US}`, 'u'),
  new RegExp(` (?:can|could|shall|may|when) (?:we|i|you|u)(?: (?:please|pls|plz|all|just|also|can))* ${SET_UP}(?: on)?${SMALL} call(?= |$)`, 'u'),
  // "Let's get on a call", "Can schedule a call", "Schedule the call today", "Quick call at 2:30?"
  new RegExp(` (?:lets|let us)(?: (?:please|pls|all|just))* (?:${SET_UP}(?: on)?${SMALL} call|connect|speak|talk)(?= |$)`, 'u'),
  new RegExp(` (?:schedule|arrange|setup|set up|book)${SMALL} call(?= |$)`, 'u'),
  / for (?:a |an )?(?:quick |short |brief |urgent )?call(?= (?:with (?:you|u)|today|tomorrow|now|asap|urgently)| $)/u,
  new RegExp(` (?:need|want) (?:a |an )?(?:quick |short |brief |urgent )?call${WITH_US}`, 'u'),
  / (?:quick|short|brief|urgent) call(?= (?:at|today|tomorrow|now|asap|please|pls)| $)/u,
  // "call karo", "phone kar dijiye", "ek baar baat karni hai"
  / (?:call|phone|fon) (?:karo|kariye|kijiye|kijiyega|karna|krna|karein|karen|kardo|krdo|(?:kar|kr) (?:do|dijiye|dena|lo|lijiye))(?= |$)/u,
  / baat (?:karni|karna|krni|krna) (?:hai|he|h|thi|tha)(?= |$)/u,
]

/** Wording that mentions a call without asking us for one. It cancels only its own part of a sentence. */
const NOT_AN_ASK: readonly RegExp[] = [
  // The client will make the call: "I will call you", "We'll call back". ("Can I call you?" asks, so it is not here.)
  / (?:i|we) (?:am |are )?(?:\S+ )?calling(?= |$)/u,
  / (?<!(?:you|u) )(?:will|ll|shall) (?!(?:you|u|we|i|someone|somebody|anyone|anybody) )(?:\S+ )?(?:call|ring|phone|connect)(?= |$)/u,
  // Someone else arranges it: "We will set up a call with the bank". ("Will you schedule a call" asks.)
  / (?:will|ll|shall) (?!(?:you|u|we|i|someone|somebody|anyone|anybody) )(?:\S+ )?(?:schedule|set up|setup|book|arrange|fix|do|have|get on|hop on|jump on)(?: \S+){0,4} call(?= |$)/u,
  // "I will not be available for a call", "not free to talk", "cannot take the call"
  / (?:not|wont|cant|cannot|unable)(?: (?:be|been|able|to|currently|really))* (?:available|free|talk|speak|call|connect|join|pick|answer|take|attend)(?= |$)/u,
  / (?:no need|dont|do not|never|need not|not required)(?: \S+){0,3} (?:call|ring|phone|connect)(?= |$)/u,
]

/** An open offer, not a request, in the whole sentence: "any clarifications, pls call me", "if needed call me". */
const OPEN_OFFER =
  / (?:any (?:clarifications?|quer(?:y|ies)|doubts?|questions?|issues?|help|concerns?)|if (?:(?:you|u) (?:have(?! time)|need|want|face|get|find|require|still)|any|needed|required|there)|in case)(?= )/u

/** The [File shared: name] tag is not the client's words. */
const FILE_TAG = /\[[^[\]]*\]/gu
const MENTION = /@\d{6,}/gu
const SENTENCE_BREAK = /[.?!;\n\r]+/u

/** True when an INCOMING client message asks our team for a call. The caller checks who sent it. */
export function asksForCall(body: string | null | undefined): boolean {
  const text = (body ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(FILE_TAG, ' ')
    .replace(MENTION, ' ')
    .replace(/https?:\/\/\S+/gu, ' ')
    .replace(/(\d)\.(\d)/gu, '$1:$2') // "1.30pm" is one time, not two sentences
    .replace(/(?<=\b(?:i|we|he|she|they|you))['’`]ll\b/gu, ' will')
    .replace(/['’`]/gu, '')
  const plain = (part: string) => ` ${part.replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim()} `
  const asks = (part: string) => ASKS.some((p) => p.test(part)) && !NOT_AN_ASK.some((p) => p.test(part))
  // A sentence asks as a whole, or in one part of it: "I will not be available tomorrow, please call today".
  return text
    .split(SENTENCE_BREAK)
    .some((sentence) => !OPEN_OFFER.test(plain(sentence)) && [sentence, ...sentence.split(',')].some((part) => asks(plain(part))))
}

export const CALL_REQUEST_RULE = 'client asks for a call: never without a ticket'
export const CALL_REQUEST_TITLE = 'Client asks for a call'

/**
 * Client messages that ask for a call only (the caller checks). The request must end on an open ticket:
 *  - both models close a ticket ("Done, but call me tomorrow"): it stays open.
 *  - the votes end in no_action: the ticket a voter named, else a call request ticket that is already open (so a
 *    second "Pl call" never opens a second one), else a new ticket.
 * Any other outcome is unchanged.
 */
export function keepCallRequest(final: FinalDecision, a: Vote, b: Vote, open: readonly { id: string; title: string | null }[] = []): FinalDecision {
  const as = (decision: FinalDecision['decision'], targetConversationId: string | null, source: 'A' | 'B'): FinalDecision => ({
    decision, targetConversationId, agreed: false, source, rule: CALL_REQUEST_RULE,
  })
  if (final.decision === 'close') return as('continue', final.targetConversationId, final.source ?? 'A')
  if (final.decision !== 'no_action') return final
  for (const d of ['continue', 'close', 'reopen'] as const) {
    if (a.decision === d) return as(d === 'reopen' ? d : 'continue', a.target_conversation_id, 'A')
    if (b.decision === d) return as(d === 'reopen' ? d : 'continue', b.target_conversation_id, 'B')
  }
  const existing = open.find((t) => t.title?.startsWith(CALL_REQUEST_TITLE))
  if (existing) return as('continue', existing.id, 'A')
  return as('new', null, b.decision === 'new' && a.decision !== 'new' ? 'B' : 'A')
}

/**
 * The vote whose title and summary go on the ticket after keepCallRequest. A voter that saw no ticket work wrote
 * nothing usable: a new ticket gets plain words, and an open ticket keeps the summary it has.
 */
export function callRequestVote(vote: Vote, decision: FinalDecision['decision']): Vote {
  if (vote.decision !== 'no_action' && (decision !== 'new' || vote.title.trim())) return vote
  if (decision !== 'new') return { ...vote, summary: '' }
  return { ...vote, title: CALL_REQUEST_TITLE, summary: 'The client asked our team for a call.', tag: 'neutral', fault: 'neither' }
}
