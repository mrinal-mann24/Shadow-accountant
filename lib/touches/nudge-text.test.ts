import { describe, expect, it } from 'vitest'
import {
  fallbackPhrase,
  GENERIC_PHRASE,
  isNudgeText,
  isValidPhrase,
  joinItems,
  MAX_PHRASE_CHARS,
  NUDGE_FIRST_FRAME,
  NUDGE_SECOND_FRAME,
  nudgeText,
} from './nudge-text'
import { FIRST_TOUCH_OFFICE, isAutoTouchText } from './templates'

describe('nudgeText', () => {
  it('puts the item wording in the first or second frame', () => {
    expect(nudgeText(['the November bank statement'], 1)).toBe('Hi, reminder for the November bank statement. Please share.')
    expect(nudgeText(['the November bank statement'], 2)).toBe(
      'Hi, following up on the November bank statement. Please share at the earliest.',
    )
  })

  it('joins several items and names a repeated wording once', () => {
    expect(joinItems(['a'])).toBe('a')
    expect(joinItems(['a', 'b'])).toBe('a and b')
    expect(joinItems(['a', 'b', 'c'])).toBe('a, b and c')
    expect(joinItems([])).toBe(GENERIC_PHRASE)
    expect(nudgeText(['the purchase bills', 'the purchase bills', 'the packing log'], 1)).toContain('for the purchase bills and the packing log.')
  })
})

describe('isNudgeText and isAutoTouchText', () => {
  const samples = [
    nudgeText(['the November bank statement'], 1),
    nudgeText(['the purchase bills for November, the packing log and the Superfoods credit note SF/CN/26-27/013'], 2),
    nudgeText([GENERIC_PHRASE], 1),
  ]

  it('recognises every nudge, also with changed case, spacing or no final full stop', () => {
    for (const s of samples) {
      expect(isNudgeText(s), s).toBe(true)
      expect(isAutoTouchText(s), s).toBe(true)
      expect(isAutoTouchText(`  ${s.toUpperCase().replace(/\.$/, '')}  `), s).toBe(true)
      expect(isAutoTouchText(s.replace(/ /g, '\n')), s).toBe(true)
    }
  })

  it('does not take a human team message for a nudge', () => {
    for (const s of [
      'Hi, a gentle reminder to share the November bank statement.',
      'Hi, following up on the bank statement. Can you share it today?',
      'Hi Madam, please share the November bank statement',
      'Hi, a gentle reminder from our side on the bank statement. Please share by today. Thank you.',
      NUDGE_FIRST_FRAME.replace('{items}', ''),
    ]) {
      expect(isNudgeText(s), s).toBe(false)
      expect(isAutoTouchText(s), s).toBe(false)
    }
  })

  it('the first-touch templates are still recognised', () => {
    expect(isAutoTouchText(FIRST_TOUCH_OFFICE.data)).toBe(true)
    expect(isNudgeText(FIRST_TOUCH_OFFICE.data)).toBe(false)
  })

  it('still recognises the wording retired on 4 Dec 2026 (already sent messages)', () => {
    expect(isNudgeText('Hi, a gentle reminder from our side on the GST invoices. Please share when you get a chance. Thank you.')).toBe(true)
    expect(isNudgeText('Hi, following up on the GST invoices. Please share at the earliest so we can complete your books. Thank you.')).toBe(true)
    expect(isAutoTouchText('Hi, thank you. We have received your request and are working on it. We will update you shortly.')).toBe(true)
    expect(isAutoTouchText('Thank you, we have received this. We will update it in the books and let you know if anything is missing.')).toBe(true)
  })

  it('recognises the short one-phrase texts (the touches job checks its ledger for these, see confirmTouches)', () => {
    for (const s of ['Noted', 'Noted.', 'Thank you', 'Thank You.', 'Will check and revert back shortly']) {
      expect(isAutoTouchText(s), s).toBe(true)
    }
    for (const s of ['Ok noted', 'Thank you so much', 'Will update you shortly']) {
      expect(isAutoTouchText(s), s).toBe(false)
    }
  })

  it('both frames end with a full stop and have one {items} slot', () => {
    for (const f of [NUDGE_FIRST_FRAME, NUDGE_SECOND_FRAME]) {
      expect(f.split('{items}')).toHaveLength(2)
      expect(f.endsWith('.')).toBe(true)
    }
  })
})

describe('isValidPhrase', () => {
  const item = 'Bank statement November 2026'

  it('accepts a short plain noun phrase with only numbers from the item', () => {
    expect(isValidPhrase('the November 2026 bank statement', item)).toBe(true)
    expect(isValidPhrase('the Superfoods credit note SF/CN/26-27/013', 'Physical copy of Superfoods credit note SF/CN/26-27/013')).toBe(true)
  })

  it('rejects invented numbers, request words, greetings, sensitive words, links and odd shapes', () => {
    for (const p of [
      'the November 2025 bank statement', // 2025 is not in the item
      'the bank statement for ₹45,000',
      'please share the bank statement',
      'Hi, the bank statement',
      'the bank statement.',
      'the bank login details',
      'the payment proof',
      'the statement at https://example.com',
      'the statement from [email]',
      'x',
      'the '.repeat(30),
      'the a b c d e f g h i j k l m',
    ]) {
      expect(isValidPhrase(p, item), p).toBe(false)
    }
    expect(isValidPhrase(null, item)).toBe(false)
    expect(isValidPhrase(42, item)).toBe(false)
    expect(isValidPhrase('a'.repeat(MAX_PHRASE_CHARS + 1), item)).toBe(false)
  })
})

describe('fallbackPhrase', () => {
  it('cleans our internal remarks and keeps names as they are', () => {
    expect(fallbackPhrase('Bank statement November 2026')).toBe('the bank statement November 2026')
    expect(fallbackPhrase('Purchase invoices August to December uploaded to Google Drive')).toBe('the purchase invoices August to December')
    expect(fallbackPhrase('All purchase invoices available')).toBe('the purchase invoices')
    expect(fallbackPhrase('Zomato reports for Almora')).toBe('the Zomato reports for Almora')
    expect(fallbackPhrase('the packing log.')).toBe('the packing log')
  })

  it('uses the generic wording when the item cannot be shown', () => {
    expect(fallbackPhrase('Statement for account [number]')).toBe(GENERIC_PHRASE)
    expect(fallbackPhrase('')).toBe(GENERIC_PHRASE)
    expect(fallbackPhrase('Please share the bank statement')).toBe(GENERIC_PHRASE)
    expect(fallbackPhrase('GST portal login')).toBe(GENERIC_PHRASE)
  })
})
