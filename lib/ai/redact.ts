// Hides credential values in text before it reaches an AI model, the browser (Ask AI tool output) or storage
// (council ticket titles and summaries). CLAUDE.md: never read, copy, store or echo client passwords or credentials.
// Pure and client-safe. Heuristic by design:
//   * the VALUE after a credential word is hidden ("OTP is 445566", 'password: "Ab,c@1"', "pin number 1234")
//   * account or card numbers right after "a/c", "account" or "card" are hidden
// and ordinary accounting text is left alone ("OTP is required", "PIN code 560001", ARN, CPIN, challan, ITC numbers).
// A linear scan (no nested regex quantifiers), so a long message cannot make it slow.

export const HIDDEN = '[hidden]'

/** Credential words. Short ones (WEAK) also appear in ordinary text, so they need a sign that a value follows. */
const KEY = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(one\s?time\s?password|otp|password|passward|pasword|passwrd|paswrd|pass\s?word|passcode|pswd|psw|pwd|upi\s?pin|mpin|tpin|atm\s?pin|pin|cvv|user\s?id|userid|username|user\s?name|login\s?id|net\s?banking\s?id|customer\s?id|crn|पासवर्ड|ओटीपी|passwords|pass|pw|p\/w|un|uid|user)(?![\p{L}\p{N}])`,
  'giu',
)
/** Same words, matched at one exact position. */
const KEY_AT = new RegExp(KEY.source, 'iuy')
const WEAK = /^(passwords|pass|pw|p\/w|un|uid|user)$/i
/** Words that may sit between the key and the value. */
const FILLER = /^(is|was|hai|h|hain|ka|ki|ke|yeh|ye|ya|my|mera|meri|the|new|naya|number|no|num|code|for|:|=|-|–)$/iu
/** Words that show there is no value ("OTP is required", "password reset link sent"). */
const NO_VALUE =
  /^(change|changed|reset|required|needed|incorrect|wrong|expired|expire|expires|sent|shared|share|send|kar|karo|diya|please|pls|not|nahi|nhi|aaya|aya|received|bhejo|bhej|update|updated|link|portal|login|and|or|to|will|are|bhi|mil|gaya|ho|hoga|chahiye|ok|okay|verified|generated|request|requested|via|on|from|through|sms|email|mail|bata|batao|goes|go|going|comes|come|coming|arrives|arrive|reaches|reach|needs)$/iu
const MAX_FILLERS = 2
const JOINER = /^(?:->|=>|[:=\-–]|[*_~]+)$/u
/** Longest value read after a short word. They repeat in ordinary text, so an unbounded read could get slow. */
const MAX_WEAK_VALUE = 200
const HAS_CODE = /[\d@#$%^&*!]/

/** Account or card number right after "a/c", "account (no)" or "card": 9 to 18 digits, or 4-4-4-4 card groups. */
const ACCOUNT_NUMBER =
  /(\b(?:a\/c|acc(?:oun)?t|card)\b(?:\s*(?:no|number|num)\b)?[^\d\n]{0,12})(\d{9,18}|\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,3})?)(?!\d)/giu

type Token = { start: number; end: number; text: string; quoted: boolean }

/** Next token at or after `i`: a quoted string, a joiner, or a run of non-space characters (end punctuation dropped). */
function nextToken(s: string, i: number, max = Infinity): Token | null {
  let p = i
  while (p < s.length && /\s/.test(s[p])) p++
  if (p >= s.length) return null
  const q = s[p]
  if (q === '"' || q === "'" || q === '“' || q === '‘') {
    const close = q === '“' ? '”' : q === '‘' ? '’' : q
    const len = s.slice(p + 1, p + 200).indexOf(close)
    if (len > 0) return { start: p, end: p + len + 2, text: s.slice(p + 1, p + 1 + len), quoted: true }
  }
  // Leading ":" "=" "-" "->" are joiners, not part of the value.
  if (/[:=\-–]/.test(q)) {
    const end = /[=-]/.test(q) && s[p + 1] === '>' ? p + 2 : p + 1
    return { start: p, end, text: s.slice(p, end), quoted: false }
  }
  // WhatsApp bold / italic marks that close the label ("*Pw:* x", "*Pw*: x"). Marks that start a value belong to it.
  let k = p
  while (k < s.length && /[*_~]/.test(s[k])) k++
  if (k > p && (k === s.length || /[\s:=]/.test(s[k]))) return { start: p, end: k, text: s.slice(p, k), quoted: false }
  let e = p
  while (e < s.length && e - p < max && !/\s/.test(s[e]) && s[e] !== '<' && s[e] !== '>') e++
  while (e > p && /[.,;!?)\]]/.test(s[e - 1]) && !s.startsWith(HIDDEN, e - HIDDEN.length)) e--
  return { start: p, end: e, text: s.slice(p, e), quoted: false }
}

/**
 * Credential words at the start of the token: where the last one starts (-1 when none), and whether the token holds
 * nothing else ("OTP", "/password:", "pw:"). Scanning resumes at that last word, which keeps long repeats linear.
 */
function leadingKeys(s: string, tok: Token): { last: number; only: boolean } {
  let p = tok.start
  let last = -1
  while (p < tok.end) {
    while (p < tok.end && /[/,&+|(*_~.:=\-–]/.test(s[p])) p++
    if (p >= tok.end) break
    KEY_AT.lastIndex = p
    const m = KEY_AT.exec(s)
    if (!m) return { last, only: false }
    if (WEAK.test(m[1]) && !/^[\s*_~]{0,5}[:=\-–]/.test(s.slice(KEY_AT.lastIndex, KEY_AT.lastIndex + 6))) return { last, only: false }
    last = p
    p = KEY_AT.lastIndex
  }
  return { last, only: last >= 0 }
}

/** A value glued to the next label ("abc,password x"): where that label starts, so its own value is hidden too; else -1. */
function gluedKeyAt(s: string, tok: Token): number {
  for (let p = Math.max(tok.start, tok.end - 25); p < tok.end; p++) {
    if (!/[,/;|&]/.test(s[p])) continue
    KEY_AT.lastIndex = p + 1
    if (KEY_AT.test(s) && /^[:=*_~\-–]*$/.test(s.slice(KEY_AT.lastIndex, tok.end))) return p + 1
  }
  return -1
}

/** Whether a short word is really followed by a value, from the joiner seen and what the value looks like. */
function weakKeyHasValue(key: string, joiner: 'strong' | 'dash' | null, value: Token): boolean {
  const code = value.quoted || HAS_CODE.test(value.text)
  if (key === 'pw' || key === 'p/w') return joiner !== null || code
  if (key === 'user') return joiner !== null && code
  return joiner === 'strong' || (joiner === 'dash' && code)
}

export function maskCredentials(text: string | null | undefined): string {
  if (!text) return text ?? ''
  const cuts: { start: number; end: number }[] = []
  KEY.lastIndex = 0
  for (let m = KEY.exec(text); m; m = KEY.exec(text)) {
    const key = m[1].toLowerCase()
    let at = m.index + m[0].length
    if (key === 'pw' && /^\.\s/.test(text.slice(at, at + 2))) at++
    const max = WEAK.test(key) ? MAX_WEAK_VALUE : Infinity
    let tok = nextToken(text, at, max)
    // "PIN code 560001" is a postal code, not a credential.
    if (key === 'pin' && tok && /^code$/i.test(tok.text)) continue
    let fillers = 0
    let joiner: 'strong' | 'dash' | null = null
    while (tok && !tok.quoted) {
      if (JOINER.test(tok.text)) {
        if (/[:=]/.test(tok.text)) joiner = 'strong'
        else if (/[-–]/.test(tok.text)) joiner ??= 'dash'
      } else if (FILLER.test(tok.text) && fillers <= MAX_FILLERS) fillers++
      else break
      at = tok.end
      tok = nextToken(text, at, max)
    }
    if (!tok || !tok.text) continue
    // Already masked (text masked when stored, then again when shown): leave it, or "[hidden]" becomes "[hidden]]".
    if (!tok.quoted && tok.text.startsWith(HIDDEN.slice(0, -1))) {
      KEY.lastIndex = tok.end
      continue
    }
    const keys = tok.quoted ? { last: -1, only: false } : leadingKeys(text, tok)
    if (!tok.quoted) {
      if (keys.only) {
        KEY.lastIndex = keys.last
        continue
      }
      if (NO_VALUE.test(tok.text) || FILLER.test(tok.text)) {
        KEY.lastIndex = at
        continue
      }
      if (tok.text.length < 3) continue
      if (/^(19|20)\d{2}$/.test(tok.text)) continue
    }
    if (WEAK.test(key) && !weakKeyHasValue(key, joiner, tok)) {
      if (keys.last >= 0) KEY.lastIndex = keys.last
      continue
    }
    cuts.push({ start: tok.quoted ? tok.start + 1 : tok.start, end: tok.quoted ? tok.end - 1 : tok.end })
    const glued = tok.quoted ? -1 : gluedKeyAt(text, tok)
    KEY.lastIndex = glued >= 0 ? glued : tok.end
  }
  let out = ''
  let from = 0
  for (const c of cuts) {
    out += text.slice(from, c.start) + HIDDEN
    from = c.end
  }
  out += text.slice(from)
  return out.replace(ACCOUNT_NUMBER, (_all, lead: string) => `${lead}${HIDDEN}`)
}

const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g
const PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/g

/**
 * Hides PAN and GSTIN numbers in text the AI writes (ticket titles and summaries, Teams cards), so a client's tax ids
 * are not repeated outside the chat they were sent in: "[GSTIN]", "[PAN]". Client messages themselves are not changed.
 */
export function maskTaxIds(text: string): string {
  return text.replace(GSTIN, '[GSTIN]').replace(PAN, '[PAN]')
}

/** maskCredentials for optional fields: null and undefined stay as they are. */
export function maskNullable<T extends string | null | undefined>(text: T): T {
  return (text == null ? text : maskCredentials(text)) as T
}

/** True when masking would change the text, i.e. it carries a credential value. */
export function hasCredential(text: string | null | undefined): boolean {
  return !!text && maskCredentials(text) !== text
}
