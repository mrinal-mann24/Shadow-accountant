// Does a client's WhatsApp message leave our team owing a reply? Pure, deterministic and client-safe.
// Spec: specs/ticket-reply-state.md.
//
//   ack:         "Done", "Ok thanks", "Payment done", "Shared already", "haan ji", "👍"
//   promise:     "Will share tomorrow", "We will update you asap.", "I can share this by Dec10th", "kal tak bhej dunga"
//   needs_reply: everything else, including any question, any request to us, any file, and anything long, and a
//                promise with a second point ("Will send. Also add the Dec invoice", "GST password changed, will share").
//
// Conservative by design: when a rule is not sure, the answer is needs_reply, which is the behaviour before this
// classifier existed (every client message puts the ticket on us).
import { ACK_WORDS as PREFILTER_ACK_WORDS } from '@/lib/followups/prefilter'
import { ACK_WORDS as RULE_ACK_WORDS } from '@/lib/touches/classify-rules'

export type ClientReplyIntent = 'ack' | 'promise' | 'needs_reply'

/**
 * Longer messages are never read as an ack or a promise. Acks and promises on WhatsApp are short ("Done", "Will
 * share by Friday"; "Apologies for the delay. On it. Will be done today" is 50 characters). Past about two lines a
 * message usually carries new information or a second point, so the team should see it as owed.
 */
export const MAX_INTENT_CHARS = 120

const QUESTION_MARK = /[?？❓❔⁉]/u
/**
 * va-bot tags a non-text message in brackets: "[File shared: <name>]", "[Voice note]", "[Image]", "[Location]". The
 * team must open what was sent, so any bracket tag needs a reply.
 */
const BRACKET_TAG = /\[[^\]]*\]/u
/** Emojis that read as an acknowledgement. Any other emoji (😡, 😢, 🤔) makes the message need a reply. */
const ACK_EMOJI = /[👍👌🙏✅✔☑🤝👏💯🙂😊😀😃😄😁🫡❤💐🌹⭐👆]/gu
const ANY_EMOJI = /\p{Extended_Pictographic}/u
const HUM = /^h+m+$/u
const ORDINAL = /^\d{1,2}(?:st|nd|rd|th)?$/u
const MONTH = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\d{0,2}(?:st|nd|rd|th)?$/u
/** "I'll", "we'll", "you'll": expanded to "i will" before apostrophes are dropped, because "ill" and "well" are words too. */
const CONTRACTED_FUTURE = /(?<![\p{L}])(i|we|u|you|they|he|she)['’]ll(?![\p{L}])/giu
/** Hinglish "it is done" forms, read as the word "done": "ho gaya", "kar diya", "bhej diya", "de diya". */
const HINGLISH_DONE = /(?<![\p{L}\p{N}])(?:ho ?(?:gaya|gya|gayi|gyi|gaye|gye)|(?:kar|kr|bhej|de) ?(?:diya|dia|di|diye))(?![\p{L}\p{N}])/gu

const set = (words: string): Set<string> => new Set(words.split(/\s+/u).filter(Boolean))

/** Greetings are not acks: "Hello sir" after a silence is often a nudge. */
const GREETINGS = set('hi hii hiii hello helo hey namaste namaskar gm gn morning mrng morng afternoon evening night नमस्ते')
/** Words that fill an ack but carry no ack on their own ("Sir", "Payment", "It"). */
const FILLER = set(`
  sir mam maam madam ji bhai bro team dear all everyone you u so much very a lot and the it its this that same from
  my our side end have has had been is was i we just now with for already payment h he hai hu hoon also update info
  information details confirmation है जी`)
/** "Something is done": with only ack words and fillers around it ("Payment done", "Shared already"). */
const COMPLETION = set(`
  done completed complete shared sent paid uploaded cleared submitted filed transferred received recd rcvd
  forwarded mailed emailed updated acknowledged ack approved signed deposited`)
const ACK_SET = new Set(
  [...RULE_ACK_WORDS, ...PREFILTER_ACK_WORDS, ...COMPLETION, ...FILLER].filter((w) => !GREETINGS.has(w)),
)

/** Question words anywhere ("ok but why is GST different", "payment kab hoga"). */
const QUESTION_WORDS = set(`
  why what whats how hows which whom whose kya kyu kyun kyon kab kaise kaisa kaisi kitna kitne kitni kaun kon kahan
  kaha kidhar`)
/** Question words only at the start ("When is it due" asks; "will share when ready" does not). */
const QUESTION_LEADS = set('when where who')
const AUX = set('is are am was were do does did can could will would shall should may might have has had')
const AUX_SUBJECTS = set('i we you u it this that they he she there the my our your ur anyone someone anybody somebody')
/** Asking anywhere in the message ("Ok, will you share the report"). */
const QUESTION_PHRASES = [
  'can you', 'could you', 'would you', 'will you', 'do you', 'did you', 'are you', 'have you', 'should you',
  'can u', 'could u', 'will u', 'do u', 'did u', 'r u', 'can i', 'can we', 'could i', 'could we', 'may i',
  'shall i', 'shall we', 'should i', 'should we', 'is it', 'is this', 'is there', 'are there', 'any update',
  'any updates', 'any news', 'any progress', 'any status',
]

/** A request to our team ("Yes please send", "Please add me", "bhej do"). */
const REQUEST_WORDS = set(`
  please pls plz plss plzz kindly request requested requesting need needs needed require required want wanted
  chahiye dijiye dijie dijiyega kijiye kijie karo kardo krdo bhejo bhejdo batao btao bataye bataiye bataiyega dena
  dedo lmk urgent urgently`)
const REQUEST_PHRASES = [
  'kar do', 'kr do', 'bhej do', 'bata do', 'de do', 'let me know', 'call me', 'send me', 'share me', 'remind me',
  'tell me', 'inform me', 'help me',
]
/** A message that starts with one of these, after any "ok sir", tells us to do something ("Send the invoice"). */
const IMPERATIVES = set(`
  send share check confirm call update tell provide make prepare file do look see revert reply add remove change
  correct revise process pay clear arrange give forward mail email upload inform let find note ask keep put submit
  cancel stop start verify raise generate book delete`)
const LEAD_FILLER = set('ok okay okk k kk yes yeah ya yup haan han ha ji sir mam maam madam sure fine dear bhai also and then so hi hello hey')

/** Something is wrong or still open ("Not done yet", "ok but ...", "GST login not working"). */
const CONCERN_WORDS = set(`
  not no nope nahi nahin nhi nai dont didnt doesnt havent hasnt hadnt cant cannot couldnt wont wouldnt wasnt isnt
  arent unable but however though although still yet wrong incorrect mistake error issue issues problem problems
  missing deadline penalty complaint disappointed unhappy stuck failed fail failing rejected declined bounced`)

const FUTURE_WORDS = set('will wil shall gonna')
/** Hinglish first person future or present ("bhej dunga", "kar denge", "ho jayega", "kal bhejta hu"). */
const HINGLISH_FUTURE = set(`
  dunga dungi denge dega degi karunga karungi karenge karega karegi kardunga kardungi kardenge krdunga krdenge
  dedunga dedenge bhejunga bhejungi bhejenge bhejega bhejdunga bhejdenge jayega jayegi jaega jaegi jaayega jaayegi
  hojayega hojaega milega milegi bhejta bhejti bhejte bataunga bataungi batayenge bataenge batata batati batate
  dekhta dekhti dekhunga dekhenge`)
const HINGLISH_FUTURE_PHRASES = ['karta hu', 'karta hoon', 'karti hu', 'karti hoon', 'karte hai', 'karte hain']
const ON_IT_WORDS = set('checking processing')
const ON_IT_PHRASES = [
  'on it', 'on this', 'doing it', 'doing the needful', 'working on', 'in progress', 'under process', 'looking into',
  'let me check', 'going to',
]
const ACTIONS = set(`
  share send update clear pay do check upload revert get arrange transfer provide give mail email forward submit
  file complete finish process deposit sign make prepare collect release settle confirm call inform sort`)

const TIME_WORDS = set(`
  today tonight tomorrow tomorow tommorow tommorrow tmrw tmr tommo tomo 2moro 2mrw eod eow asap soon shortly kal aaj
  parso monday tuesday wednesday thursday friday saturday sunday`)
const TIME_PATTERNS = [
  / (?:next|this) week /u,
  / (?:in )?some ?time /u,
  / in a while /u,
  / thodi der /u,
  / end of (?:the )?(?:day|week|month) /u,
  / by (?:\d{1,2}(?:st|nd|rd|th)?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\d{0,2}(?:st|nd|rd|th)?|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|evening|noon|night|afternoon|morning|lunch) /u,
  / (?:in|within) (?:a |an )?(?:\d+|few|couple of|some|one|two) ?(?:min|mins|minute|minutes|hour|hours|hr|hrs|day|days) /u,
]
/** Words that may sit around a time in a bare time answer ("By Monday sir", "kal tak", "in 10 mins"). */
const TIME_FILLER = set(`
  by in within till until before some time sometime few a an couple of one two min mins minute minutes hour hours
  hr hrs day days next this week end the evening morning afternoon night noon lunch tak tk se pehle mein me max
  maximum latest while thodi der mon tue tues wed thu thur thurs fri sat sun`)

function words(text: string): string[] {
  const lower = text
    .toLowerCase()
    .replace(/['’`]/gu, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim()
  return lower.replace(HINGLISH_DONE, 'done').split(' ').filter(Boolean)
}

function hasPhrase(joined: string, phrases: readonly string[]): boolean {
  return phrases.some((p) => joined.includes(` ${p} `))
}

function isQuestion(w: string[], joined: string): boolean {
  if (w.some((x) => QUESTION_WORDS.has(x))) return true
  if (QUESTION_LEADS.has(w[0])) return true
  if (AUX.has(w[0]) && AUX_SUBJECTS.has(w[1] ?? '')) return true
  return hasPhrase(joined, QUESTION_PHRASES)
}

function isImperative(w: string[]): boolean {
  const first = w.find((x) => !LEAD_FILLER.has(x))
  return !!first && IMPERATIVES.has(first)
}

function isAckWords(w: string[]): boolean {
  if (!w.length || !w.every((x) => ACK_SET.has(x) || HUM.test(x))) return false
  return w.some((x) => HUM.test(x) || !FILLER.has(x))
}

function hasTime(w: string[], joined: string): boolean {
  return w.some((x) => TIME_WORDS.has(x)) || TIME_PATTERNS.some((p) => p.test(joined))
}

/** A bare time answer to "when will you send it?": "Tomorrow", "By Monday sir", "kal tak", "by 10th". */
function isTimeOnly(w: string[], joined: string): boolean {
  if (!hasTime(w, joined)) return false
  return w.every((x) => TIME_WORDS.has(x) || TIME_FILLER.has(x) || ACK_SET.has(x) || ORDINAL.test(x) || MONTH.test(x))
}

/** Sentence breaks. A promise message may have several sentences, but each must be an ack, a promise or courtesy. */
const SENTENCE_BREAK = /[.,;!\n\r]+/u
/** Joins inside one sentence: the clause after it may carry on a promise ("Will check and revert"). */
const SOFT_JOINS = set('and then aur')
/** Starts a new point ("Ok will send. Also add the Dec invoice", "Meanwhile pass the entry"). */
const HARD_JOINS = set('also meanwhile but bhi')
/** A clause of only these sits fine next to a promise ("Apologies for the delay. On it."). */
const COURTESY = new Set([
  ...set('sir mam maam madam ji bhai bro team dear all everyone good sorry apologies apology apologise apologize for the delay inconvenience'),
  ...GREETINGS,
])
/** Things a promise is usually about. A noun outside this list ("books", "TDS", "password") is new information. */
const OBJECTS = set(`
  invoice invoices bill bills statement statements bank data document documents doc docs payment payments detail
  details report reports file files it this that same them rest remaining balance`)
/** Pronouns, helpers and Hinglish verb stems that a plain promise is made of ("I can", "will be", "bhej dunga"). */
const PROMISE_GLUE = set(`
  i we you u me us main mai hum ham can could be on doing needful working progress under looking into going to let
  kar kr karke krke bhej bhejke de ho hoga hogi karta karti karte`)
/**
 * Every word of a promise clause must be one of these. A promise is short and plain ("Will share the bank statement
 * by 15th"); any other word may carry a second point the team must read, so the message needs a reply.
 */
const PROMISE_VOCAB = new Set([
  ...ACK_SET, ...FUTURE_WORDS, ...HINGLISH_FUTURE, ...ON_IT_WORDS, ...ACTIONS, ...TIME_WORDS, ...TIME_FILLER,
  ...OBJECTS, ...PROMISE_GLUE, ...COURTESY,
])

function inPromiseVocab(x: string): boolean {
  return PROMISE_VOCAB.has(x) || ORDINAL.test(x) || MONTH.test(x) || HUM.test(x)
}

/** One clause commits to do something later: future, on it, "I can" + action, a time + action, or a bare time. */
function isPromiseClause(w: string[]): boolean {
  const joined = ` ${w.join(' ')} `
  if (w.some((x) => FUTURE_WORDS.has(x) || ON_IT_WORDS.has(x) || HINGLISH_FUTURE.has(x))) return true
  if (hasPhrase(joined, ON_IT_PHRASES) || hasPhrase(joined, HINGLISH_FUTURE_PHRASES)) return true
  // "I can share this by Dec10th", "we can send"
  const can = / (?:i|we) (?:can|could) (?:(\S+) )?(\S+) /u.exec(joined)
  if (can && (ACTIONS.has(can[1] ?? '') || ACTIONS.has(can[2]))) return true
  if (hasTime(w, joined) && w.some((x) => ACTIONS.has(x))) return true
  return isTimeOnly(w, joined)
}

type Clause = { w: string[]; continues: boolean }

/**
 * Splits a message into clauses on sentence breaks and on joining words. `continues` is true when the clause follows
 * another clause of the same sentence through soft joins only ("check | and | revert").
 */
function clauses(source: string): Clause[] {
  const out: Clause[] = []
  for (const sentence of source.split(SENTENCE_BREAK)) {
    let cur: string[] = []
    let joins: string[] = []
    let first = true
    const flush = () => {
      if (!cur.length) return
      out.push({ w: cur, continues: !first && joins.length > 0 && joins.every((j) => SOFT_JOINS.has(j)) })
      first = false
      cur = []
      joins = []
    }
    for (const x of words(sentence)) {
      if (SOFT_JOINS.has(x) || HARD_JOINS.has(x)) {
        flush()
        joins.push(x)
      } else {
        cur.push(x)
      }
    }
    flush()
  }
  return out
}

/**
 * A promise, conservatively: every clause is an ack, courtesy or a promise made only of promise words, and at least
 * one clause is a promise. A clause soft-joined to a promise may be a bare action ("Will check and revert").
 */
function isPromise(source: string, inVocab = inPromiseVocab, isCommitment = isPromiseClause): boolean {
  let promised = false
  let prev: 'ack' | 'courtesy' | 'promise' | null = null
  for (const c of clauses(source)) {
    let kind: 'ack' | 'courtesy' | 'promise'
    if (isAckWords(c.w)) kind = 'ack'
    else if (c.w.every((x) => COURTESY.has(x))) kind = 'courtesy'
    else if (!c.w.every(inVocab)) return false
    else if (isCommitment(c.w) || (c.continues && prev === 'promise' && c.w.some((x) => ACTIONS.has(x)))) kind = 'promise'
    else return false
    prev = kind
    if (kind === 'promise') promised = true
  }
  return promised
}

/** A question, a request, an instruction or a problem: the wording blockers of clientReplyIntent. */
function asksOrWorries(w: string[], joined: string): boolean {
  if (isQuestion(w, joined)) return true
  if (w.some((x) => REQUEST_WORDS.has(x)) || hasPhrase(joined, REQUEST_PHRASES)) return true
  // "Check karke bataunga": a Hinglish promise often starts with the English verb.
  const hinglishFuture = w.some((x) => HINGLISH_FUTURE.has(x)) || hasPhrase(joined, HINGLISH_FUTURE_PHRASES)
  if (isImperative(w) && !hinglishFuture) return true
  return w.some((x) => CONCERN_WORDS.has(x))
}

/**
 * The intent of one INCOMING client message. Only 'needs_reply' should put a ticket on our team; 'ack' and
 * 'promise' leave whose turn it is unchanged. Order: blockers (empty, file, too long, question, request, imperative,
 * concern) first, then ack, then promise, else needs_reply.
 */
export function clientReplyIntent(body: string | null | undefined): ClientReplyIntent {
  const source = (body ?? '').normalize('NFKC')
  const text = source.replace(/\s+/gu, ' ').trim()
  if (!text || BRACKET_TAG.test(text) || text.length > MAX_INTENT_CHARS || QUESTION_MARK.test(text)) return 'needs_reply'

  const expanded = source.replace(CONTRACTED_FUTURE, '$1 will')
  const w = words(expanded)
  const otherEmoji = ANY_EMOJI.test(text.replace(ACK_EMOJI, ''))
  // No words: emojis only. "👍", "🙏🏻" are acks; "😡" or "..." need a reply.
  if (!w.length) return ANY_EMOJI.test(text) && !otherEmoji ? 'ack' : 'needs_reply'
  const joined = ` ${w.join(' ')} `

  if (asksOrWorries(w, joined)) return 'needs_reply'

  if (otherEmoji) return 'needs_reply'
  if (isAckWords(w)) return 'ack'
  if (isPromise(expanded)) return 'promise'
  return 'needs_reply'
}

/** Words in our team's message that ask the client for something (an answer, an approval, a file). */
const TEAM_ASK_WORDS = set('please pls plz plss kindly confirm confirmation approve approval share revert lmk request')
const TEAM_ASK_PHRASES = [
  'shall we', 'should we', 'can we', 'could we', 'may we', 'let us know', 'let me know', 'can you', 'could you',
  'would you', 'will you', 'do you', 'are you', 'go ahead',
]
/** Acks that close a point ("Thanks", "Done", "Received", "Noted", "Got it"), as opposed to a bare yes or ok. */
const CLOSING_ACK = new Set([
  ...set('thanks thank thanku thankyou thanx thnx thnks thx tq ty tysm shukriya dhanyavaad dhanyawad noted received recd rcvd got acknowledged ack'),
  ...[...COMPLETION].filter((x) => x !== 'approved'),
])

/** Our team's message asks the client a question or for something: a question mark or a request word. */
export function teamAskedClient(body: string | null | undefined): boolean {
  const text = (body ?? '').normalize('NFKC')
  if (QUESTION_MARK.test(text)) return true
  const w = words(text)
  return w.some((x) => TEAM_ASK_WORDS.has(x)) || hasPhrase(` ${w.join(' ')} `, TEAM_ASK_PHRASES)
}

/**
 * Does an incoming client message leave whose turn it is unchanged? `prevTeamBody` is the team message the client is
 * answering (null when the message before it was not ours, or is not known).
 *
 * needs_reply never keeps the turn. After a team question or request ("Shall we file GSTR-1?", "Please confirm the
 * amount") a bare "Yes", "Ok", "haan", "theek hai", "Sure" or 👍 is an answer that lets us act, so the turn moves to
 * us; only a closing ack ("Thanks", "Done", "Received", "Noted") or a promise keeps it. Otherwise any ack or promise
 * keeps it. Spec: specs/ticket-reply-state.md.
 */
export function keepsTurnAfter(prevTeamBody: string | null | undefined, body: string | null | undefined): boolean {
  const intent = clientReplyIntent(body)
  if (intent === 'needs_reply') return false
  if (intent === 'promise' || !teamAskedClient(prevTeamBody)) return true
  return words((body ?? '').normalize('NFKC')).some((x) => CLOSING_ACK.has(x))
}

/** va-bot's tag for a shared file, and links to a file in a shared drive (a meeting link is not one). */
const FILE_TAG = /\[File shared: [^\]\n]*\]/giu
const FILE_LINK = /https?:\/\/(?:(?:drive|docs)\.google\.com|[\w-]+\.sharepoint\.com|1drv\.ms|onedrive\.live\.com|(?:www\.)?dropbox\.com|we\.tl)\/\S*/giu
const MENTION = /@\d{8,}/gu
/**
 * The only words a caption may use to be a label ("HDFC statement for Nov", "Rs 3240 trfd towards MSME invoice"), next to
 * FILLER, COMPLETION, months and numbers. Anything else (a name, a verb, "today", "awaited") may carry a request.
 */
const LABEL_WORDS = set(`
  bill bills invoice invoices statement statements bank credit debit card note notes voucher vouchers receipt receipts
  challan challans ledger ledgers report reports register registers sales sale purchase purchases expense expenses
  salary payroll stock inventory cash book petty rent agreement gst gstr gstr1 gstr3b tds tcs itr form pan aadhaar msme
  tally backup excel pdf sheet copy copies photo photos image scan file files document documents doc docs data working
  summary list month year fy date dated number rs inr amount amt total trfd transfer towards pymt payments account acc
  upi neft rtgs imps cheque attached enclosed herewith fyi reference ref of in hdfc icici sbi axis kotak baroda canara
  idfc indusind pnb federal`)
const NUMBER = /^\d+(?:st|nd|rd|th)?$/u
/** A file name that is trouble by itself ("GST demand notice.pdf"): someone senior should see it. */
const FILE_TROUBLE = set('notice demand scrutiny summons legal blocked suspended terminate termination cancellation')

function isLabel(w: string[]): boolean {
  // "Approved" with a file answers our question.
  if (w.includes('approved')) return false
  return w.every((x) => LABEL_WORDS.has(x) || FILLER.has(x) || COMPLETION.has(x) || MONTH.test(x) || NUMBER.test(x))
}

/** Words that may also sit in a client's plain update ("Ok will check with staff", "Documents sent via email to ..."). */
const UPDATE_EXTRA = set('staff team manager office with them him her try ask via through drive folder whatsapp group processed')

function isUpdateClause(w: string[]): boolean {
  return isPromiseClause(w) || w.some((x) => COMPLETION.has(x) || x === 'processed')
}

/**
 * The client only sends or tells us something, so nobody is waiting for an answer: a file or a file link with at most a
 * label, or a short update on their side ("Ok will check with staff", "Documents sent via email"). Used only to decide
 * who gets a Teams card (specs/teams-cards-less-noise.md): the ticket itself stays on us, as clientReplyIntent says.
 * Conservative like the rest of this file: any question, request, problem or unknown word means it is not "only informs".
 * A bare ack returns false here, because it can answer our question: use keepsTurnAfter for those.
 */
export function clientOnlyInforms(body: string | null | undefined): boolean {
  const source = (body ?? '').normalize('NFKC')
  const rest = source.replace(FILE_TAG, ' ').replace(FILE_LINK, ' ')
  const shared = rest !== source
  if ((source.match(FILE_TAG) ?? []).some((tag) => words(tag.replace(/_/gu, ' ')).some((x) => FILE_TROUBLE.has(x)))) return false
  const told = rest.replace(MENTION, ' ').replace(CONTRACTED_FUTURE, '$1 will')
  const text = told.replace(/\s+/gu, ' ').trim()
  if (!text) return shared
  if (BRACKET_TAG.test(text) || text.length > MAX_INTENT_CHARS || QUESTION_MARK.test(text)) return false
  if (ANY_EMOJI.test(text.replace(ACK_EMOJI, ''))) return false
  const w = words(told)
  const joined = ` ${w.join(' ')} `
  // "Payment to be done by today" is work for us.
  if (asksOrWorries(w, joined) || joined.includes(' to be ')) return false
  if (shared) return isLabel(w)
  if (isAckWords(w)) return false
  return isPromise(told, (x) => inPromiseVocab(x) || UPDATE_EXTRA.has(x), isUpdateClause)
}
