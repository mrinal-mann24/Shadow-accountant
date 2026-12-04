// Client nudge wording: a fixed frame (decided in chat, 3 Dec 2026) with only the item wording written by the model.
// The frame is what lets every part of Shadow recognise a nudge as our automatic message when it comes back through
// va-bot (isNudgeText, used by isAutoTouchText): it must never count as a human team reply or as a new document ask.
// Pure and client-safe. The model call is in nudge-phrase.ts.

/** First nudge on the items. {items} is the joined item wording. Short on purpose (4 Dec 2026: longer read as AI). */
export const NUDGE_FIRST_FRAME = 'Hi, reminder for {items}. Please share.'
/** Second (last) nudge. */
export const NUDGE_SECOND_FRAME = 'Hi, following up on {items}. Please share at the earliest.'
/** Frames used before 4 Dec 2026: never sent again, still recognised in messages already sent. */
const RETIRED_FRAMES = [
  'Hi, a gentle reminder from our side on {items}. Please share when you get a chance. Thank you.',
  'Hi, following up on {items}. Please share at the earliest so we can complete your books. Thank you.',
]

/** Longest item wording kept, in characters. */
export const MAX_PHRASE_CHARS = 80
const MAX_PHRASE_WORDS = 12
/** Used when an item's own wording cannot be shown (masked values, nothing left after cleaning). */
export const GENERIC_PHRASE = 'the documents we asked for'

/** "a", "a and b", "a, b and c". */
export function joinItems(phrases: string[]): string {
  const p = phrases.filter((x) => x.trim())
  if (p.length <= 1) return p[0] ?? GENERIC_PHRASE
  return `${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}`
}

/**
 * The nudge to send. `n` is the highest nudge number among the items (2 means at least one item is on its last
 * nudge, so the firmer wording is used). Duplicate wordings are named once.
 */
export function nudgeText(phrases: string[], n: number): string {
  const unique = [...new Set(phrases.map((x) => x.trim()).filter(Boolean))]
  return (n >= 2 ? NUDGE_SECOND_FRAME : NUDGE_FIRST_FRAME).replace('{items}', joinItems(unique))
}

function normalise(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function framePattern(frame: string): RegExp {
  const [before, after] = normalise(frame).split('{items}')
  // Any item wording between the fixed parts; a trailing full stop is optional.
  return new RegExp(`^${escape(before)}.{1,${MAX_PHRASE_CHARS * 4}}${escape(after.replace(/\.$/, ''))}\\.?$`, 'u')
}

const FRAMES = [NUDGE_FIRST_FRAME, NUDGE_SECOND_FRAME, ...RETIRED_FRAMES].map(framePattern)

/**
 * True when a message is one of our nudges (the fixed frame around any item wording, ignoring case and spacing).
 * Known limit, as for the touch templates: a person who types the frame by hand is treated the same way.
 */
export function isNudgeText(body: string | null | undefined): boolean {
  if (!body) return false
  const t = normalise(body)
  return FRAMES.some((re) => re.test(t))
}

/** Words that belong to the frame or to a request, never to the item wording itself. */
const NOT_IN_PHRASE = /(?<![\p{L}])(hi|hello|dear|please|pls|kindly|share|send|upload|thank|thanks|reminder|urgent|asap|immediately)(?![\p{L}])/iu
/** Sensitive things a nudge never names (same list as the planner's item filter, plus links and contact details). */
const UNSAFE = /https?:|www\.|@|\[|\]|\n|(?<![\p{L}\p{N}])(otp|password|passcode|pin|login|credential|payment|pay|fee|fees|aadhaa?r|passport|kyc)(?![\p{L}\p{N}])/iu

function numbers(text: string): string[] {
  return text.match(/\d+/g) ?? []
}

/**
 * True when the model's wording for an item can be put in the frame: short, plain, no request words or greetings,
 * nothing sensitive, and no number that is not in the item itself (the model must not invent dates or amounts).
 */
export function isValidPhrase(phrase: unknown, item: string): phrase is string {
  if (typeof phrase !== 'string') return false
  const p = phrase.trim()
  if (p.length < 3 || p.length > MAX_PHRASE_CHARS) return false
  if (p.split(/\s+/).length > MAX_PHRASE_WORDS) return false
  if (NOT_IN_PHRASE.test(p) || UNSAFE.test(p)) return false
  if (/[.!?;:]$/.test(p)) return false
  const allowed = new Set(numbers(item))
  return numbers(p).every((d) => allowed.has(d))
}

/** First words that are ordinary nouns or adjectives, so they can be lowercased ("Bank statement" -> "bank statement"). Names ("Zomato") stay as they are. */
const COMMON_FIRST_WORDS = new Set([
  'bank', 'purchase', 'purchases', 'sales', 'sale', 'expense', 'expenses', 'monthly', 'updated', 'latest', 'physical',
  'fresh', 'signed', 'scanned', 'invoice', 'invoices', 'bill', 'bills', 'credit', 'debit', 'statement', 'statements',
  'payroll', 'salary', 'stock', 'inventory', 'ledger', 'rent', 'lease', 'vendor', 'customer', 'loan', 'cash', 'petty',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
])

/** Trailing notes from our side that read oddly to the client ("... uploaded to Google Drive", "... available"). */
const TAIL = /\s+(?:uploaded\s+(?:to|on)\s+(?:the\s+)?(?:google\s+)?drive|on\s+(?:the\s+)?(?:google\s+)?drive|available)$/iu

/**
 * The item's own wording when the model's is not usable: the item already masked by the caller, with our trailing
 * notes removed and a lowercase first letter (unless it starts a name or a code). Falls back to GENERIC_PHRASE.
 */
export function fallbackPhrase(maskedItem: string): string {
  let p = maskedItem.normalize('NFKC').replace(/\s+/g, ' ').trim().replace(/[.!?;:]+$/u, '')
  p = p.replace(TAIL, '').replace(/^all\s+/iu, '')
  const first = p.split(' ')[0] ?? ''
  if (COMMON_FIRST_WORDS.has(first.toLowerCase()) && /^[A-Z][a-z]/.test(first)) p = p[0].toLowerCase() + p.slice(1)
  if (!/^(the|a|an)\s/iu.test(p) && p) p = `the ${p}`
  return isValidPhrase(p, maskedItem) ? p : GENERIC_PHRASE
}
