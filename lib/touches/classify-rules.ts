// Fixed rules that label the obvious client messages before any model call (files, OTPs, ok / thanks, forwarded
// portal or bank alerts). Pure and client-safe. Conservative by design: when a rule is not sure it returns null and
// the model decides. Spec: specs/touches-v1.md (Classification).
import { hasCredential } from '@/lib/ai/redact'
import type { TouchLabel } from './types'

/** va-bot stores a file as "[File shared: <name>]", with any caption after it. */
const FILE_TAG = /\[File shared:[^\]]*\]/giu
/** A voice note cannot be read by rules: the model decides from the earlier messages. */
const VOICE_FILE = /\[File shared:[^\]]*\.(?:ogg|opus|oga|mp3|m4a|aac|amr|wav)\s*\]/iu
const VOICE_TYPES = new Set(['audio', 'ptt', 'voice'])
/** WhatsApp system events, deleted messages and the like: never an ask. */
const SYSTEM_TYPES = new Set([
  'revoked',
  'e2e_notification',
  'notification',
  'notification_template',
  'gp2',
  'call_log',
  'protocol',
  'ciphertext',
  'broadcast_notification',
  'reaction',
])

const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}‍️⃣]/gu
const HAS_EMOJI = /\p{Extended_Pictographic}/u

/** Words that make up a short acknowledgement or greeting (English, Hinglish, a little Hindi). */
export const ACK_WORDS = new Set([
  'ok', 'okay', 'okey', 'okie', 'okk', 'okkk', 'k', 'kk', 'oki',
  'thanks', 'thank', 'thanku', 'thankyou', 'thanx', 'thnx', 'thnks', 'thx', 'tq', 'ty', 'tysm',
  'you', 'u', 'so', 'much', 'very', 'a', 'lot', 'and',
  'noted', 'sure', 'done', 'yes', 'yeah', 'yep', 'yup', 'ya', 'yaa', 'received', 'got', 'it',
  'great', 'perfect', 'fine', 'cool', 'nice', 'alright', 'welcome', 'good', 'gud',
  'hi', 'hii', 'hiii', 'hello', 'helo', 'hey', 'namaste', 'namaskar', 'gm', 'gn',
  'morning', 'mrng', 'morng', 'afternoon', 'evening', 'night',
  'sir', 'mam', 'maam', 'madam', 'bhai', 'bro', 'team', 'dear', 'all', 'everyone',
  'ji', 'haan', 'han', 'haa', 'ha', 'theek', 'thik', 'thk', 'hai', 'h', 'he', 'achha', 'acha', 'accha',
  'shukriya', 'dhanyavad', 'dhanyawad',
  'ठीक', 'है', 'जी', 'हाँ', 'हां', 'धन्यवाद', 'ओके', 'शुक्रिया', 'नमस्ते',
])
const HUM = /^h+m+$/u
const MAX_ACK_CHARS = 60
const MAX_ACK_WORDS = 8

const OTP_WORD = /(?<![\p{L}\p{N}])(otp|one\s?time\s?password|verification\s?code|login\s?code|auth(?:entication)?\s?code|security\s?code|ओटीपी)(?![\p{L}\p{N}])/iu
/** A forwarded SMS with a code: "445566 is your OTP for ...", "Do not share it with anyone". */
const OTP_SMS = /\b(?:is\s+(?:your|the)\s+(?:otp|one\s?time\s?password|verification\s?code))|\bdo\s+not\s+share\s+(?:it|this|the|your|otp)/iu
const MAX_OTP_CHARS = 60
/** A login id or password given with its value: "user id: x", "password - y", "pwd is z". */
const CREDENTIAL_VALUE =
  /(?<![\p{L}\p{N}])(?:password|passwd|pwd|user\s?id|userid|login\s?id|username|user\s?name|mpin|upi\s?pin|पासवर्ड)\s*(?::|=|-|–|\bis\b)\s*\S/iu
const MAX_CREDENTIAL_CHARS = 200

/** Strong signs of a forwarded GST portal or income tax message. */
const GST_NOTICE =
  /dear\s+taxpayer|(?<![\p{L}])gstn(?![\p{L}])|goods\s+and\s+services\s+tax\s+network|acknowledgement\s+reference\s+number|this\s+is\s+a\s+system\s+generated|do\s+not\s+reply\s+to\s+this/iu
const FILED = /(?:has|have)\s+been\s+(?:successfully\s+)?(?:filed|submitted|e-?verified)|(?:filed|submitted|e-?verified)\s+successfully|successfully\s+(?:filed|submitted|e-?verified)/iu
const ARN = /\barn\b\s*(?:is|no\.?|number|:|-)?\s*[a-z]{2}\d{4,}/iu
/** A bank debit or credit alert: the verb, an account or card, and an amount. */
const BANK_VERB = /\b(?:debited|credited)\b/iu
const BANK_ACCOUNT = /\b(?:a\/?c|acct|account|card)\b|[x*]{2,}\d{3,4}(?!\d)/iu
const AMOUNT = /(?:\brs\.?|\binr|₹)\s?\d/iu
const BANK_EXTRA = /avl\.?\s?bal|avbl\.?\s?bal|available\s+balance|upi\s+ref|\bimps\b|\bneft\b|\brtgs\b/iu
/** A forward with any of these has an ask from the client on top: the model decides. */
const ASK =
  /\?|(?<![\p{L}])(please|pls|plz|kindly|can\s+you|could\s+you|check|confirm|what|why|when|how|kya|kyu|kyon|kab|kaise|batao|bataye|bata\s+do|dekh|karo|kar\s+do|bhejo|send|share)(?![\p{L}])/iu
const NOT_YOU = /not\s+you\s*\?/giu

function plain(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

/** True for "ok", "thank you sir", "haan ji theek hai", "👍", "Good morning 🙏" and the like. */
function isAck(text: string): boolean {
  if (!text || text.length > MAX_ACK_CHARS || text.includes('?')) return false
  const words = text
    .toLowerCase()
    .replace(EMOJI, ' ')
    .replace(/[.,!~\-_*'"()]+/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean)
  if (!words.length) return HAS_EMOJI.test(text) && !/[\p{L}\p{N}]/u.test(text)
  if (words.length > MAX_ACK_WORDS) return false
  return words.every((w) => ACK_WORDS.has(w) || HUM.test(w))
}

/** A bare code the client pastes: 4 to 8 digits ("445566", "445 566"), not a round amount or a year. */
function isBareCode(text: string): boolean {
  const t = text.replace(/[.,!]+$/u, '')
  const digits = /^\d{4,8}$/u.test(t) ? t : /^\d{3}[\s-]\d{3}$/u.test(t) ? t.replace(/[\s-]/gu, '') : null
  if (!digits) return false
  if (/00$/u.test(digits)) return false
  if (/^(?:19|20)\d{2}$/u.test(digits)) return false
  return true
}

function isOtp(text: string): boolean {
  if (isBareCode(text)) return true
  if (OTP_SMS.test(text)) return true
  if (text.length <= MAX_OTP_CHARS && OTP_WORD.test(text)) return true
  return text.length <= MAX_CREDENTIAL_CHARS && CREDENTIAL_VALUE.test(text) && hasCredential(text)
}

function isForwardedNotice(text: string): boolean {
  const gst = GST_NOTICE.test(text) || (FILED.test(text) && ARN.test(text))
  const bank = BANK_VERB.test(text) && AMOUNT.test(text) && (BANK_ACCOUNT.test(text) || BANK_EXTRA.test(text))
  if (!gst && !bank) return false
  return !ASK.test(text.replace(NOT_YOU, ' '))
}

/**
 * The label a fixed rule can give, or null when the model must decide.
 *   data: a file with no caption (or only an "ok" style caption), or a media message with no text.
 *   otp: a bare code, a short message about an OTP, a forwarded OTP SMS, or a login id / password with its value.
 *   ack: ok / thanks / noted / greetings / emoji only (also Hinglish: ji, haan, theek hai).
 *   other: WhatsApp system events, or a forwarded GST portal or bank alert with nothing asked on top.
 */
export function ruleLabel(body: string, messageType: string | null): TouchLabel | null {
  const raw = plain(body ?? '')
  const type = messageType?.trim().toLowerCase() || null
  const hasFile = /\[File shared:/iu.test(raw)
  const text = plain(raw.replace(FILE_TAG, ' '))

  if (type && SYSTEM_TYPES.has(type)) return 'other'
  if (type === 'sticker' && !text) return 'ack'
  if ((type && VOICE_TYPES.has(type)) || VOICE_FILE.test(raw)) return text && !hasFile ? ruleOnText(text) : null

  if (hasFile) {
    if (!text || isAck(text)) return 'data'
    return null
  }
  if (!text) return type && type !== 'chat' && type !== 'text' ? 'data' : null
  return ruleOnText(text)
}

function ruleOnText(text: string): TouchLabel | null {
  if (isOtp(text)) return 'otp'
  if (isForwardedNotice(text)) return 'other'
  if (isAck(text)) return 'ack'
  return null
}
