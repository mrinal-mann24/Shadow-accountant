// "Is this the same follow-up item?" for the follow-ups job (job.ts insertItem). Pure and client-safe.
// A new promise or document request is dropped when an open or missed item of the same kind and client from another
// message is the same item. 9 Dec 2026 check: paraphrases slipped through ("HDFC statement 23-30 Nov" vs "bank
// statement 23 to 30 Nov", two TDS challan items 2 minutes apart, "Purchase invoices" asked twice), so items are
// normalised (plurals, months, numbers, a few synonyms) before the word overlap, and two items in the same conversation
// need less overlap. Items that name different months, numbers or codes (Q2, 3B, 16A), banks, document or tax types
// (current vs savings, advance vs professional tax) or different names (Brightline vs Northwind) are never the same.

/** Word overlap (Jaccard) from which two items of the same kind and client count as the same item. */
export const DUPLICATE_SIMILARITY = 0.6
/** The same, when both items come from the same conversation (the council's thread): paraphrases of one ask. */
export const SAME_CONVERSATION_SIMILARITY = 0.45

/** Words that carry no meaning for "is this the same item" (articles, politeness, generic verbs, where it goes). */
const FILLER = new Set([
  'a', 'an', 'the', 'of', 'for', 'to', 'and', 'or', 'on', 'in', 'at', 'by', 'with', 'from', 'as', 'is', 'are', 'be',
  'this', 'that', 'these', 'those', 'it', 'its', 'our', 'your', 'my', 'me', 'us', 'we', 'you', 'i', 'him', 'her',
  'them', 'their', 'please', 'pls', 'plz', 'kindly', 'sir', 'mam', 'maam', 'madam', 'ji', 'share', 'send', 'provide',
  'give', 'upload', 'forward', 'submit', 'get', 'prepare', 'shared', 'sent', 'copy', 'copies', 'will', 'shall',
  'all', 'any', 'some', 'details', 'detail', 'related', 'regarding', 'kar', 'ka', 'ki', 'ke', 'do', 'de',
  'uploaded', 'drive', 'google', 'gdrive', 'whatsapp', 'mail', 'email', 'month', 'months', 'till', 'upto', 'until',
])

const MONTHS: Record<string, string> = {
  jan: 'jan', january: 'jan', feb: 'feb', february: 'feb', mar: 'mar', march: 'mar', apr: 'apr', april: 'apr',
  may: 'may', jun: 'jun', june: 'jun', jul: 'jul', july: 'jul', aug: 'aug', august: 'aug', sep: 'sep', sept: 'sep',
  september: 'sep', oct: 'oct', october: 'oct', nov: 'nov', november: 'nov', dec: 'dec', december: 'dec',
}
const MONTH_SET = new Set(Object.values(MONTHS))

/** Spellings and short forms that mean the same document word. */
const SYNONYMS: Record<string, string[]> = {
  stmt: ['statement'], stmnt: ['statement'], statment: ['statement'], bill: ['invoice'], bills: ['invoice'],
  inv: ['invoice'], cc: ['credit', 'card'], acct: ['account'], ac: ['account'], doc: ['document'], docs: ['document'],
  challans: ['challan'],
}

/** Bank names: two items naming different banks are different items. */
const BANKS = new Set([
  'hdfc', 'icici', 'sbi', 'axis', 'kotak', 'idfc', 'yes', 'federal', 'bandhan', 'indusind', 'pnb', 'canara', 'bob',
  'union', 'rbl', 'au', 'hsbc', 'citi', 'dbs', 'idbi', 'boi', 'iob', 'uco', 'karnataka', 'saraswat', 'equitas', 'ujjivan',
])
/**
 * Document, account and tax types: two items naming different types ("bank" and "card", "sale" and "purchase",
 * "current" and "saving" account, "advance" and "professional" tax) are different items.
 */
const TYPES = new Set([
  'bank', 'card', 'loan', 'sale', 'purchase', 'salary', 'payroll', 'expense', 'rent', 'gst', 'tds', 'tcs', 'pf', 'esi',
  'current', 'saving', 'od', 'cash', 'advance', 'professional', 'property', 'income',
])

/**
 * Common words of the trade: capitalised in an item ("Salary Register"), they are still not a name. A capitalised
 * word outside this list (and not a month) is read as a name ("Brightline", "Northwind").
 */
const COMMON = new Set([
  'statement', 'register', 'invoice', 'receipt', 'voucher', 'ledger', 'report', 'return', 'challan', 'working', 'sheet',
  'account', 'tax', 'payment', 'pay', 'file', 'filing', 'create', 'check', 'list', 'data', 'backup', 'tally', 'entry',
  'reconciliation', 'certificate', 'agreement', 'document', 'form', 'fy', 'financial', 'year', 'quarter', 'credit',
  'debit', 'note', 'stock', 'inventory', 'balance', 'profit', 'loss', 'vendor', 'customer', 'party', 'missing',
  'pending', 'revised', 'final', 'draft', 'new', 'old', 'details', 'amount', 'quantity', 'lot', 'bifurcation',
  'breakup', 'summary', 'copy', 'mis', 'brs', 'itr', 'gstr', 'pan', 'tan', 'emi', 'bill',
])

/** Plural to singular for ordinary words ("invoices" -> "invoice", "salaries" -> "salary"); short words kept. */
function singular(w: string): string {
  if (w.length <= 3 || /\d/.test(w)) return w
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`
  if (/(ss|us|is)$/.test(w)) return w
  return w.endsWith('s') ? w.slice(0, -1) : w
}

function token(w: string): string[] {
  if (/^\d+$/.test(w)) return [String(Number(w))] // "05" -> "5"
  if (SYNONYMS[w]) return SYNONYMS[w]
  if (MONTHS[w]) return [MONTHS[w]]
  const s = singular(w)
  return SYNONYMS[s] ?? [s]
}

/**
 * Normalised words of an item: lowercase, ordinals and ranges split ("23rd-30th" -> 23 30), quarters and return codes
 * joined ("Quarter 2", "Q-2" -> q2; "GSTR-3B", "GSTR 1" -> gstr3b, gstr1), filler dropped.
 */
export function itemTokens(item: string): string[] {
  return item
    .toLowerCase()
    .replace(/(\d+)(?:st|nd|rd|th)(?![\p{L}])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}])(?:q|qtr|quarter)[\s-]*([1-4])(?![\p{L}\p{N}])/gu, 'q$1')
    .replace(/(?<![\p{L}\p{N}])(gstr|itr)[\s-]*(\d{1,2}[a-z]?)(?![\p{L}\p{N}])/gu, '$1$2')
    .replace(/[^\p{L}\p{N}&\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w))
    .flatMap(token)
    .filter((w) => w && !FILLER.has(w))
}

/** Lowercase, punctuation and extra spaces removed, filler dropped, plurals, months and synonyms normalised. */
export function normaliseItem(item: string): string {
  return itemTokens(item).join(' ')
}

function part(ws: Set<string>, pick: (w: string) => boolean): Set<string> {
  return new Set([...ws].filter(pick))
}

const isNumber = (w: string) => /^\d+$/.test(w)
/** A number or a code with a digit ("2026", "q2", "3b", "16a", "gstr1", "26as"). */
const hasDigit = (w: string) => /\d/.test(w)
const CATEGORIES: ((w: string) => boolean)[] = [(w) => MONTH_SET.has(w), (w) => BANKS.has(w), (w) => TYPES.has(w)]

/**
 * True when the items name different things of one kind:
 *   - both name a month, bank or type and share none of that kind ("October" vs "November", "current" vs "saving");
 *   - each names a number or code the other lacks ("Q2" vs "Q3 2026" vs "Q2 2026", "GSTR-1" vs "GSTR-3B",
 *     "Form 16" vs "Form 16A"). A number only one side adds is fine ("23 to 30 Nov" and "23 to 30 Nov 2026").
 */
function conflicts(A: Set<string>, B: Set<string>): boolean {
  const byKind = CATEGORIES.some((pick) => {
    const a = part(A, pick)
    const b = part(B, pick)
    return a.size > 0 && b.size > 0 && ![...a].some((w) => b.has(w))
  })
  if (byKind) return true
  const onlyA = [...A].some((w) => hasDigit(w) && !B.has(w))
  const onlyB = [...B].some((w) => hasDigit(w) && !A.has(w))
  return onlyA && onlyB
}

/** Names in an item: words written with a capital (or in capitals) that are not months or common trade words. */
function names(item: string): Set<string> {
  const out = new Set<string>()
  for (const raw of item.split(/[^\p{L}\p{N}&]+/u)) {
    if (!/^\p{Lu}/u.test(raw)) continue
    for (const w of token(raw.toLowerCase())) {
      if (w && !FILLER.has(w) && !MONTH_SET.has(w) && !COMMON.has(w) && !TYPES.has(w) && !BANKS.has(w) && !hasDigit(w)) out.add(w)
    }
  }
  return out
}

/** A word that tells two items apart when the other item has a different one in its place: a name or a type. */
function distinguishing(w: string, nameSet: Set<string>): boolean {
  return nameSet.has(w) || TYPES.has(w)
}

/**
 * Same item: same normalised text; or no conflict (month, number, bank, type) and either a word overlap (Jaccard) of
 * DUPLICATE_SIMILARITY (SAME_CONVERSATION_SIMILARITY when both come from the same conversation), or, with `subset`
 * (document requests), one item's words all inside the other's, at least two of them, the extra words adding no
 * number, bank or type ("Purchase invoices" and "Purchase invoices August to December"). Promises never use `subset`:
 * "File GSTR-1 return" and "File GSTR-1 return for Ananta" can be two filings.
 */
export function sameItem(a: string, b: string, o: { sameConversation?: boolean; subset?: boolean } = {}): boolean {
  const x = normaliseItem(a)
  const y = normaliseItem(b)
  if (!x || !y) return a.trim().toLowerCase() === b.trim().toLowerCase()
  if (x === y) return true
  const A = new Set(x.split(' '))
  const B = new Set(y.split(' '))
  if (conflicts(A, B)) return false
  // Only one names a bank ("Bank statement" and "Bandhan bank statement"): the same item only in one conversation or
  // when they share a month or a number ("Bank statement 23 to 30 Nov" and "HDFC bank statement 23 Nov to 30 Nov").
  const banked = (S: Set<string>) => [...S].some((w) => BANKS.has(w))
  if (banked(A) !== banked(B) && !o.sameConversation && ![...A].some((w) => B.has(w) && (MONTH_SET.has(w) || isNumber(w)))) return false
  let common = 0
  for (const w of A) if (B.has(w)) common++
  // Words each side has and the other lacks. A name or type on each side ("Salary register Brightline" vs "Salary
  // register Northwind") are two items, at any overlap.
  const onlyA = [...A].filter((w) => !B.has(w))
  const onlyB = [...B].filter((w) => !A.has(w))
  const namesA = names(a)
  const namesB = names(b)
  if (onlyA.some((w) => distinguishing(w, namesA)) && onlyB.some((w) => distinguishing(w, namesB))) return false
  const jaccard = common / (A.size + B.size - common)
  if (jaccard >= DUPLICATE_SIMILARITY) return true
  // The lower bar inside one conversation is for paraphrases: at most one word swapped for another.
  if (o.sameConversation && jaccard >= SAME_CONVERSATION_SIMILARITY && Math.min(onlyA.length, onlyB.length) <= 1) return true
  if (!o.subset) return false
  const [small, big] = A.size <= B.size ? [A, B] : [B, A]
  if (small.size < 2 || common !== small.size) return false
  return [...big].filter((w) => !small.has(w)).every((w) => !isNumber(w) && !BANKS.has(w) && !TYPES.has(w))
}
