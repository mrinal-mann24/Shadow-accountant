// Cheap keyword prefilter for follow-ups, run before any model call. Pure and client-safe.
// Built for recall, not precision: a false "true" only costs one model call, a false "false" loses a promise,
// a document request or a repeat ask for good. The model (extract.ts) does the real decision.
// English, Hinglish and the usual WhatsApp shorthand ("tommo", "pls", "kal tak", "EOD").

/** Words that, alone, never carry a follow-up ("Ok sir", "Thanks", "Noted", "Good morning", "Received sir, thanks"). */
export const ACK_WORDS = [
  'ok', 'okay', 'okk', 'okie', 'k', 'kk', 'thanks', 'thank', 'thankyou', 'thx', 'ty', 'tq', 'tnx', 'you', 'u',
  'sir', 'mam', 'maam', "ma'am", 'madam', 'ji', 'bhai', 'dear', 'noted', 'sure', 'done', 'received', 'recd',
  'good', 'morning', 'afternoon', 'evening', 'night', 'gm', 'hi', 'hello', 'hey', 'hii', 'welcome', 'great',
  'fine', 'yes', 'yeah', 'ya', 'yup', 'haan', 'ha', 'han', 'theek', 'thik', 'hai', 'h', 'cool', 'alright',
  'np', 'regards', 'best', 'very', 'much', 'so', 'a', 'lot', 'all', 'the', 'and', 'nice', 'perfect', 'got', 'it',
  'shukriya', 'dhanyavaad', 'acha', 'accha', 'achha',
] as const

/** Promise verbs, English and Hinglish ("will share", "I'll send", "bhej dunga", "kar denge"). */
export const PROMISE_WORDS = [
  'will', 'shall', "i'll", "we'll", 'ill', 'gonna', 'going to', 'revert', 'get back', 'let you know', 'update you',
  'in progress', 'working on', 'ready', 'dunga', 'dungi', 'denge', 'karenge', 'karunga', 'kar dunga', 'kar denge',
  'bhej', 'bhejenge', 'bhejta', 'de dunga', 'dedunga', 'dedenge', 'ho jayega', 'hojayega', 'ho jaega', 'milega',
  'file kar', 'share kar',
] as const

/** Day and deadline words ("by tommo", "kal tak", "EOD", "by Monday"). */
export const TIME_WORDS = [
  'today', 'tonight', 'tomorrow', 'tommorow', 'tomorow', 'tommo', 'tomo', 'tmrw', 'tmr', '2moro', 'eod', 'eow',
  'eom', 'end of day', 'end of week', 'end of month', 'this week', 'next week', 'kal', 'aaj', 'parso', 'abhi',
  'asap', 'soon', 'shortly', 'few days', 'couple of days', 'within', 'tak', 'monday', 'tuesday', 'wednesday',
  'thursday', 'friday', 'saturday', 'sunday', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat',
  'sun', 'deadline', 'due date',
] as const

/** Request phrases aimed at the client ("pls share", "kindly provide", "bhej dijiye"). */
export const REQUEST_WORDS = [
  'please', 'pls', 'plz', 'plss', 'kindly', 'request you', 'requesting', 'share', 'send', 'provide', 'upload',
  'forward', 'need', 'required', 'require', 'awaiting', 'yet to receive', 'pending from your side', 'dijiye',
  'dijie', 'de dijiye', 'bhejiye', 'bhejo', 'bhej do', 'chahiye',
] as const

/** Document words (what the team chases from the client). */
export const DOCUMENT_WORDS = [
  'document', 'documents', 'doc', 'docs', 'statement', 'statements', 'invoice', 'invoices', 'bill', 'bills',
  'ledger', 'ledgers', 'receipt', 'receipts', 'voucher', 'vouchers', 'bank', 'cc', 'credit card', 'gst', 'gstr',
  'tds', 'tcs', 'pan', 'aadhaar', 'aadhar', 'form 16', 'form16', 'form 26as', '26as', 'ais', 'challan', 'challans',
  'register', 'sales', 'purchase', 'purchases', 'payroll', 'salary', 'salaries', 'payslip', 'agreement',
  'contract', 'rent', 'loan', 'emi', 'certificate', 'copy', 'copies', 'excel', 'sheet', 'pdf', 'report', 'mis',
  'p&l', 'pnl', 'balance sheet', 'financials', 'itr', 'return', 'returns', 'working', 'reconciliation', 'brs',
  'stock', 'inventory', 'expense', 'expenses', 'debit note', 'credit note', 'e-way', 'eway', 'deed', 'msme',
  'udyam', 'cheque', 'passbook',
] as const

/** Repeat-ask words ("any update", "still waiting", "kab tak", "reminder"). */
export const REPEAT_WORDS = [
  'when', 'still', 'any update', 'update', 'updates', 'status', 'waiting', 'wait', 'again', 'reminder', 'remind',
  'yet', 'pending', 'follow up', 'followup', 'follow-up', 'kab', 'kab tak', 'abhi tak', 'ab tak', 'kya hua',
  'kitna time', 'how long', 'eta', 'asap', 'urgent', 'urgently', 'chasing', 'not received', "haven't received",
  'have not received', 'nahi mila', 'nhi mila', 'nahi aaya', 'nhi aaya', 'not done', 'delay', 'delayed', 'already',
  'last week', 'pichle', 'bola tha', 'told', 'asked', 'puch', 'pucha', 'what happened', 'progress', 'done?',
] as const

/** Holding replies: the team acknowledges a question without answering it yet. */
export const HOLDING_WORDS = [
  'will check', 'checking', 'let me check', 'will revert', 'will get back', 'give me some time', 'give me a day',
  'looking into it', 'looking into this', 'dekhte hain', 'dekhta hu', 'dekhta hoon', 'check karke', 'check kar ke',
] as const

/** Words that show a reply carries the answer or the thing itself ("Checking... it is filed, ARN attached"). */
export const ANSWER_WORDS = [
  'done', 'filed', 'completed', 'shared', 'sent', 'attached', 'here is', 'here are', 'please find', 'pfa',
  'submitted', 'paid', 'uploaded', 'ho gaya', 'hogaya', 'kar diya', 'bhej diya', 'bhej di',
] as const

/**
 * Delivery words: the client says it sent or did the thing ("Done", "Shared already", "Email sent", "bhej diya",
 * "recorded"). Only these let a bare confirmation close a document request without a model call (confirm.ts).
 * Spelling variants of the same words count ("hogaya", "bhej di").
 */
export const DELIVERY_WORDS = [
  'done', 'sent', 'shared', 'uploaded', 'emailed', 'mailed', 'already', 'recorded', 'ho gaya', 'hogaya', 'ho gya',
  'hogya', 'ho chuka', 'bhej diya', 'bhej di', 'bhej dia', 'bhej diye', 'bhejdiya', 'kar diya', 'kar di', 'kar dia',
  'kardiya', 'de diya',
] as const

/**
 * Other ways to say it is sent or done ("Submitted", "Forwarded", "Updated", "On drive"): a confirmation the model
 * reads with the request it answers, never closed by the rule. "Updated" can be the client's own work ("updated the
 * sheet") or a reply to our update, so only the model with the context can tell.
 */
export const SOFT_DELIVERY_WORDS = ['submitted', 'forwarded', 'completed', 'updated', 'on drive', 'in drive', 'on mail'] as const

/**
 * Receipt words: the client got something FROM US ("Got it", "Received sir", "mil gaya"). In Indian WhatsApp these
 * mean "I saw your message", never "I sent it", so they never deliver a document request; they can only close our
 * own promise, and only through the model ("Received, thanks" right after we sent the promised file).
 */
export const RECEIPT_WORDS = ['received', 'recd', 'got it', 'mil gaya', 'mil gya'] as const

/**
 * A client saying something is already sent, done or received. Checked BEFORE the acknowledgement drop, so "Done" is
 * not lost (9 Dec 2026 check: about half of 47 overdue follow-ups were already done, mostly closed by a client
 * confirmation like these). What each kind may close: see DELIVERY_WORDS, SOFT_DELIVERY_WORDS, RECEIPT_WORDS.
 */
export const CONFIRM_WORDS = [...DELIVERY_WORDS, ...SOFT_DELIVERY_WORDS, ...RECEIPT_WORDS] as const

/**
 * Words that turn a confirmation into a negative, a promise, a doubt or a new ask ("not done", "nahi", "pending",
 * "will send", "maybe sent", "ho gaya kya", "Received nothing"). Contractions count with or without the apostrophe
 * ("haven't", "havent").
 */
export const NEGATIVE_WORDS = [
  'not', 'no', 'nahi', 'nahin', 'nhi', 'nai', 'pending', 'yet', 'will', 'shall', "i'll", "we'll", 'ill',
  'going to', 'tomorrow', 'tmrw', 'tommo', 'later', 'sending', 'trying', 'working on', 'please', 'pls', 'plz',
  'kindly', 'can you', 'could you', 'can u', 'need', 'missing', 'wrong', 'error', 'issue', 'unable', 'cannot', 'cant',
  'havent', 'hasnt', 'hadnt', 'didnt', 'dont', 'doesnt', 'wont', 'isnt', 'wasnt', 'nothing', 'none', 'maybe',
  'perhaps', 'probably', 'shayad', 'kya', 'not yet', 'abhi nahi',
] as const

/** Words a bare confirmation may hold besides the confirm and acknowledgement words: no document named. */
const BARE_FILLER = [
  'on', 'in', 'to', 'via', 'the', 'a', 'mail', 'email', 'gmail', 'drive', 'gdrive', 'whatsapp', 'wa', 'have', 'has',
  'had', 'been', 'is', 'are', 'was', 'were', 'it', 'its', 'them', 'these', 'those', 'same', 'i', 'we', 'me', 'us',
  'tha', 'thi', 'hain', 'he', 'both', 'also', 'just', 'now', 'from', 'my', 'our', 'side', 'pe', 'par', 'mein',
  'ko', 'ho', 'gaya', 'gya', 'chuka', 'bhej', 'diya', 'di', 'dia', 'diye', 'kar', 'de', 'mil', 'already', 'everything',
  'that', 'this', 'there', 'here', 'as', 'well', 'mam', 'maam', 'sir', 'ji',
] as const

/** Meeting notes headers ("MOM", "Minutes of meeting", "Action items", "Discussion points"). */
const MEETING_HEADER_RE =
  /(?<![\p{L}\p{N}])(?:mom|minutes\s+of\s+(?:the\s+)?(?:meeting|call)|meeting\s+minutes|meeting\s+notes|notes\s+of\s+(?:the\s+)?(?:meeting|call)|call\s+notes|action\s+items?|action\s+points?|discussion\s+points?|points\s+discussed|key\s+takeaways|next\s+steps|agenda)(?![\p{L}\p{N}])/iu
/** Meeting notes are long: at least this many characters. */
export const MEETING_NOTES_MIN_CHARS = 250

/** A short question (at most this many words ending in "?") counts as a possible repeat ask. */
export const SHORT_ASK_MAX_WORDS = 20

function escape(w: string): string {
  return w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** One case-insensitive regex for a word list, on word edges (letters, digits and & count as word characters). */
function wordsRegex(words: readonly string[]): RegExp {
  const alt = [...words].sort((a, b) => b.length - a.length).map((w) => escape(w).replace(/ /g, '\\s+')).join('|')
  return new RegExp(`(?<![\\p{L}\\p{N}&])(?:${alt})(?![\\p{L}\\p{N}&])`, 'iu')
}

const PROMISE_RE = wordsRegex(PROMISE_WORDS)
const TIME_RE = wordsRegex(TIME_WORDS)
const REQUEST_RE = wordsRegex(REQUEST_WORDS)
const DOCUMENT_RE = wordsRegex(DOCUMENT_WORDS)
const REPEAT_RE = wordsRegex(REPEAT_WORDS)
const HOLDING_RE = wordsRegex(HOLDING_WORDS)
const ANSWER_RE = wordsRegex(ANSWER_WORDS)
/** "25th", "1st", "25/11", "25.11.2026", "25-11". */
const DATE_RE = /(?<!\d)(?:\d{1,2}(?:st|nd|rd|th)|\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?)(?![\p{L}\p{N}])/iu
const ACK = new Set<string>(ACK_WORDS)
const CONFIRM_RE = wordsRegex(CONFIRM_WORDS)
const DELIVERY_RE = wordsRegex(DELIVERY_WORDS)
const SOFT_DELIVERY_RE = wordsRegex(SOFT_DELIVERY_WORDS)
const RECEIPT_RE = wordsRegex(RECEIPT_WORDS)
/** Negative words, plus "n't" contractions ("haven't", "didn't"). */
const NEGATIVE_RE = new RegExp(`${wordsRegex(NEGATIVE_WORDS).source}|n['’]t(?![\\p{L}])`, 'iu')
const BARE = new Set<string>([...ACK_WORDS, ...BARE_FILLER, ...CONFIRM_WORDS.filter((w) => !w.includes(' '))])

/** Lowercase words of a message with emojis, symbols and punctuation dropped. */
function words(body: string): string[] {
  return body
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'&?\s]/gu, ' ')
    .replace(/\?/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/**
 * True for empty text, emojis only, or acknowledgements only ("Ok sir", "Thanks 🙏", "Noted", "Good morning").
 * A question mark makes it a question, not an acknowledgement ("Done?").
 */
export function isAckOnly(body: string | null | undefined): boolean {
  const text = body ?? ''
  if (text.includes('?')) return false
  return words(text).every((x) => ACK.has(x))
}

/**
 * True for a holding reply ("Will check and revert", "Checking sir", "Let me check", "dekhte hain"): a holding
 * phrase and nothing that reads like the answer itself. Such a reply does not answer a repeat ask.
 */
export function isHoldingReply(body: string | null | undefined): boolean {
  const text = (body ?? '').trim()
  if (!text) return false
  return HOLDING_RE.test(text) && !ANSWER_RE.test(text)
}

/** True for words that deny, promise, doubt or ask ("not done", "will send", "please share", "ho gaya kya"). */
export function hasNegativeWord(body: string | null | undefined): boolean {
  return NEGATIVE_RE.test(body ?? '')
}

/** Could this TEAM message hold a promise or a document request? High recall. */
export function mightBeTeamFollowUp(body: string | null | undefined): boolean {
  const text = (body ?? '').trim()
  if (!text || isAckOnly(text)) return false
  return PROMISE_RE.test(text) || TIME_RE.test(text) || DATE_RE.test(text) || REQUEST_RE.test(text) || DOCUMENT_RE.test(text)
}

/** Could this message (client or team) give a date for sending documents ("by Friday", "kal tak", "25th")? High recall. */
export function mightGiveEta(body: string | null | undefined): boolean {
  const text = (body ?? '').trim()
  if (!text || isAckOnly(text)) return false
  return TIME_RE.test(text) || DATE_RE.test(text)
}

/** Could this CLIENT message be a repeat ask ("Any update?", "Still waiting", "kab tak milega")? High recall. */
export function mightBeRepeatAsk(body: string | null | undefined): boolean {
  const text = (body ?? '').trim()
  if (!text || isAckOnly(text)) return false
  if (REPEAT_RE.test(text)) return true
  return /\?\s*$/u.test(text.replace(/[\p{Extended_Pictographic}️‍\s]+$/gu, '')) && words(text).length <= SHORT_ASK_MAX_WORDS
}

/** va-bot logs a file as "[File shared: name.pdf] caption": only the caption is the client's words. */
const FILE_TAG_RE = /\[File shared:[^\]]*\]/giu

function captionOnly(body: string | null | undefined): string {
  return (body ?? '').normalize('NFKC').replace(FILE_TAG_RE, ' ').trim()
}

/**
 * True for a client message that says something is already sent or done ("Done", "Shared already", "Email sent",
 * "already on Drive", "recorded", "Received, thanks", "bhej diya"). Never for a question ("Done?"), a negative ("not
 * done", "nahi", "pending", "not yet"), a promise ("will send tomorrow") or a new ask ("please check, sent?").
 */
export function isClientConfirmation(body: string | null | undefined): boolean {
  const text = captionOnly(body)
  if (!text || text.includes('?')) return false
  return CONFIRM_RE.test(text) && !NEGATIVE_RE.test(text)
}

/**
 * A confirmation that names no document: only confirm words, acknowledgements and filler ("Done", "Sent sir",
 * "Email sent", "Shared already", "already on Drive"). "Sent the HDFC statement" is a confirmation but not bare.
 */
export function isBareConfirmation(body: string | null | undefined): boolean {
  if (!isClientConfirmation(body)) return false
  const ws = words(captionOnly(body))
  return ws.length > 0 && ws.every((x) => BARE.has(x))
}

/**
 * A confirmation that says the client sent or did something (a delivery or soft delivery word), so it may refer to a
 * document request. "Got it", "Received sir", "ok got it" are not: they only say the client saw or got our message.
 */
export function isDeliveryConfirmation(body: string | null | undefined): boolean {
  if (!isClientConfirmation(body)) return false
  const text = captionOnly(body)
  return DELIVERY_RE.test(text) || SOFT_DELIVERY_RE.test(text)
}

/**
 * A confirmation the rule may act on without a model call: bare, with a delivery word ("Done", "Sent sir", "Shared
 * already", "bhej diya", "Already on drive") and no receipt word ("Got it, done" is left to the model).
 */
export function isRuleConfirmation(body: string | null | undefined): boolean {
  if (!isBareConfirmation(body)) return false
  const text = captionOnly(body)
  return DELIVERY_RE.test(text) && !RECEIPT_RE.test(text)
}

/**
 * Pasted meeting notes or minutes from our team ("MOM", "Minutes of meeting", "Action items", "Discussion points"):
 * long, with a notes header, on several lines. Their action items are mostly our own work, so only lines addressed
 * to the client count as document requests (9 Dec 2026: "lot bifurcation" from notes became a client request).
 */
export function looksLikeMeetingNotes(body: string | null | undefined): boolean {
  const text = (body ?? '').trim()
  if (text.length < MEETING_NOTES_MIN_CHARS || !MEETING_HEADER_RE.test(text)) return false
  const lines = text.split(/\n+/).filter((l) => l.trim()).length
  return lines >= 3
}
