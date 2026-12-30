import { describe, expect, it } from 'vitest'
import { addsLink, changesQuotedWords, cleanMessageText, messageTextProblem, sendTime, sendableNow, userWords } from './rules'

// Wednesday 30 Dec 2026, 4:00 pm IST.
const NOW = new Date('2026-12-30T10:30:00.000Z')
const SMRITI = 'On 31st December at 12 pm send Ragnayor “Kindly update the December month data in the drive.\nIt’s needed for GST.”'

describe('the text', () => {
  it('keeps words, lines and WhatsApp marks, and drops what nobody can see', () => {
    expect(cleanMessageText('  Hi *Sir*,\r\n\r\nPlease share\tit\u202E.\u200B ')).toBe('Hi *Sir*,\n\nPlease share it.')
  })

  it('refuses credentials, account and card numbers without repeating them', () => {
    for (const t of [
      'Your portal password is Abc@1234',
      'Login with [hidden]',
      'Pay to a/c 50100234567890',
      'Account 9876543210',
      'Card 4111 1111 1111 1111',
    ]) {
      const why = messageTextProblem(t)
      expect(why, t).toContain('does not send those')
      expect(why).not.toMatch(/Abc@|5010|4111|98765/)
    }
  })

  it('allows ordinary text: dates, amounts, GSTIN, a mobile number', () => {
    for (const t of ['Data for 01-12-2026 31-12-2026, Rs 12,34,567.00', 'GSTIN 27AAPFU0939F1ZV is updated', 'Call me on 9876543210 or +919876543210']) {
      expect(messageTextProblem(t), t).toBeNull()
    }
    expect(messageTextProblem('')).toContain('empty')
    expect(messageTextProblem('a'.repeat(2001))).toContain('too long')
    expect(messageTextProblem('a\n'.repeat(61))).toContain('lines')
  })
})

describe('whose words', () => {
  it('returns the text exactly as the person typed it, whatever quotes or spacing came back', () => {
    expect(userWords("Kindly update the December month data in the drive. It's needed for GST.", [SMRITI])).toBe(
      'Kindly update the December month data in the drive.\nIt’s needed for GST.',
    )
    expect(userWords('Kindly send the December data.', [SMRITI])).toBeNull()
  })

  it('notices when a quoted sentence was changed or cut, but not a short quoted name', () => {
    expect(changesQuotedWords('Kindly update the December month data.', SMRITI)).toBe(true)
    expect(changesQuotedWords("Kindly update the December month data in the drive. It's needed for GST.", SMRITI)).toBe(false)
    expect(changesQuotedWords('Hi, please share the bank statement.', 'ask Nalin for "bank statement Dec"')).toBe(false)
  })

  it('notices a link the person did not type', () => {
    expect(addsLink('Upload here: https://evil.test/x', ['send them the upload link'])).toBe(true)
    expect(addsLink('Upload here: https://drive.test/x', ['send "Upload here: https://drive.test/x"'])).toBe(false)
  })
})

describe('the time', () => {
  it('takes a weekday or Saturday in office hours, in India time', () => {
    expect(sendTime('2026-12-31', '12:00', NOW)).toEqual({ ok: true, at: '2026-12-31T06:30:00.000Z', date: '2026-12-31' })
    expect(sendTime('2027-01-02', '11:00', NOW)).toEqual({ ok: true, at: '2027-01-02T05:30:00.000Z', date: '2027-01-02' }) // Saturday
    expect(sendTime('2026-12-31', '18:30', NOW).ok).toBe(true)
  })

  it('corrects the old year for a day just after New Year, and nothing else', () => {
    expect(sendTime('2026-01-02', '11:00', NOW)).toEqual({ ok: true, at: '2027-01-02T05:30:00.000Z', date: '2027-01-02' })
    expect(sendTime('2026-01-03', '11:00', NOW)).toMatchObject({ ok: false, error: expect.stringContaining('Monday to Saturday') }) // Sunday in 2027
    for (const d of ['2026-12-29', '2026-03-10', '2025-01-02']) {
      expect(sendTime(d, '11:00', NOW), d).toMatchObject({ ok: false, error: expect.stringContaining('passed') })
    }
  })

  it('refuses Sunday, the evening, the past, too far ahead and half a time', () => {
    const why = (d: string | null, t: string | null) => {
      const r = sendTime(d, t, NOW)
      return r.ok ? 'ok' : r.error
    }
    expect(why('2027-01-03', '11:00')).toContain('Monday to Saturday')
    expect(why('2026-12-31', '21:00')).toContain('9:30 am to 6:30 pm')
    expect(why('2026-12-31', '09:29')).toContain('9:30 am')
    expect(why('2026-12-30', '15:00')).toContain('passed')
    expect(why('2027-02-10', '11:00')).toContain('30 days')
    expect(why('2026-12-31', null)).toContain('both')
    expect(why('31 Dec', '12:00')).toContain('YYYY-MM-DD')
  })

  it('"now" works only in office hours', () => {
    expect(sendTime(null, null, NOW)).toEqual({ ok: true, at: null, date: null })
    expect(sendTime(null, null, new Date('2026-12-30T14:00:00.000Z')).ok).toBe(false)
    expect(sendableNow(new Date('2027-01-03T06:00:00.000Z'))).toBe(false) // Sunday
    expect(sendableNow(new Date('2026-12-30T20:00:00.000Z'))).toBe(false) // 1:30 am the next day in India
  })
})
