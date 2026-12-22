import { describe, expect, it } from 'vitest'
import { CLIENT_REOPEN_TIE_BREAK_RULE, TEAM_REPLY_TIE_BREAK_RULE, breakClientReopenTie, breakTeamReplyTie, combineVotes, validateVote } from './decide'
import type { Vote } from './types'

function v(decision: Vote['decision'], target: string | null = null, extra: Partial<Vote> = {}): Vote {
  return {
    decision,
    target_conversation_id: target,
    title: 'GST return pending',
    summary: 'Client asked about GST return.',
    tag: 'neutral',
    fault: 'neither',
    client_tone: 'neutral',
    va_tone: 'calm',
    reasoning: 'test',
    ...extra,
  }
}

const ctx = {
  open: [{ id: 'open-1', title: 'TDS', summary: '', last_message_at: '2026-11-01T10:00:00Z' }],
  recentlyClosed: [{ id: 'closed-1', title: 'Invoice', summary: '', last_message_at: '2026-11-01T10:00:00Z', closed_at: '2026-11-10T10:00:00Z' }],
}

describe('validateVote', () => {
  it('keeps a continue or close on an open ticket', () => {
    expect(validateVote(v('continue', 'open-1'), ctx).decision).toBe('continue')
    expect(validateVote(v('close', ' open-1 '), ctx).target_conversation_id).toBe('open-1')
  })

  it('keeps a reopen on a recently closed ticket', () => {
    expect(validateVote(v('reopen', 'closed-1'), ctx)).toMatchObject({ decision: 'reopen', target_conversation_id: 'closed-1' })
  })

  it('turns an invented or missing target into no_action', () => {
    expect(validateVote(v('continue', 'made-up'), ctx)).toMatchObject({ decision: 'no_action', target_conversation_id: null })
    expect(validateVote(v('close', null), ctx).decision).toBe('no_action')
  })

  it('rejects targets with the wrong status', () => {
    expect(validateVote(v('continue', 'closed-1'), ctx).decision).toBe('no_action')
    expect(validateVote(v('reopen', 'open-1'), ctx).decision).toBe('no_action')
  })

  it('forces a null target on new and no_action', () => {
    expect(validateVote(v('new', 'open-1'), ctx).target_conversation_id).toBeNull()
    expect(validateVote(v('no_action', 'open-1'), ctx).target_conversation_id).toBeNull()
  })
})

describe('combineVotes', () => {
  it('takes the decision when both agree', () => {
    expect(combineVotes(v('new'), v('new'))).toMatchObject({ decision: 'new', agreed: true, source: 'A', targetConversationId: null })
    expect(combineVotes(v('continue', 'x'), v('continue', 'x'))).toMatchObject({ decision: 'continue', targetConversationId: 'x', agreed: true })
    expect(combineVotes(v('no_action'), v('no_action'))).toMatchObject({ decision: 'no_action', agreed: true, source: null })
  })

  it('new vs continue becomes continue on the continue voter target', () => {
    expect(combineVotes(v('new'), v('continue', 'b-target'))).toMatchObject({
      decision: 'continue',
      targetConversationId: 'b-target',
      agreed: false,
      source: 'B',
    })
    expect(combineVotes(v('continue', 'a-target'), v('new'))).toMatchObject({
      decision: 'continue',
      targetConversationId: 'a-target',
      agreed: false,
      source: 'A',
    })
  })

  it('closes or reopens only when both agree on the same ticket', () => {
    expect(combineVotes(v('close', 'x'), v('close', 'x'))).toMatchObject({ decision: 'close', agreed: true })
    expect(combineVotes(v('close', 'x'), v('continue', 'y'))).toMatchObject({ decision: 'no_action', agreed: false })
    expect(combineVotes(v('reopen', 'x'), v('no_action'))).toMatchObject({ decision: 'no_action', agreed: false })
    expect(combineVotes(v('reopen', 'x'), v('new'))).toMatchObject({ decision: 'no_action', agreed: false })
  })

  it('close vs continue on the same ticket adds the message to it without closing (KRRD 20 Nov: "GSTR3B filed")', () => {
    expect(combineVotes(v('continue', 'x'), v('close', 'x'))).toMatchObject({ decision: 'continue', targetConversationId: 'x', agreed: false, source: 'A' })
    expect(combineVotes(v('close', 'x'), v('continue', 'x'))).toMatchObject({ decision: 'continue', targetConversationId: 'x', agreed: false, source: 'B' })
  })

  it('same decision on different tickets is no_action', () => {
    expect(combineVotes(v('continue', 'x'), v('continue', 'y'))).toMatchObject({ decision: 'no_action', agreed: false })
    expect(combineVotes(v('close', 'x'), v('close', 'y'))).toMatchObject({ decision: 'no_action', agreed: false })
  })

  it('anything else is no_action', () => {
    expect(combineVotes(v('new'), v('no_action'))).toMatchObject({ decision: 'no_action', agreed: false })
    expect(combineVotes(v('continue', 'x'), v('no_action'))).toMatchObject({ decision: 'no_action', agreed: false })
  })
})

describe('breakTeamReplyTie (team replies only)', () => {
  const t = (id: string, dir: string | null, at = '2026-11-10T10:00:00Z') => ({ id, last_message_direction: dir, last_message_at: at })
  const tie = (open: ReturnType<typeof t>[], a = v('continue', 'x'), b = v('continue', 'y')) => breakTeamReplyTie(combineVotes(a, b), a, b, open)

  it('picks the only candidate waiting on us, with that voter as the source', () => {
    expect(tie([t('x', 'outgoing'), t('y', 'incoming')])).toEqual({
      decision: 'continue', targetConversationId: 'y', agreed: false, source: 'B', rule: TEAM_REPLY_TIE_BREAK_RULE,
    })
    expect(tie([t('x', 'incoming'), t('y', 'outgoing')])).toMatchObject({ decision: 'continue', targetConversationId: 'x', source: 'A' })
  })

  it('picks the most recently active when both are waiting on us, A on an exact tie', () => {
    expect(tie([t('x', 'incoming', '2026-11-10T10:00:00Z'), t('y', 'incoming', '2026-11-12T10:00:00Z')])).toMatchObject({ targetConversationId: 'y', source: 'B' })
    expect(tie([t('x', 'incoming', '2026-11-12T10:00:00Z'), t('y', 'incoming', '2026-11-10T10:00:00Z')])).toMatchObject({ targetConversationId: 'x', source: 'A' })
    expect(tie([t('x', 'incoming'), t('y', 'incoming')])).toMatchObject({ targetConversationId: 'x', source: 'A' })
  })

  it('keeps no_action when neither candidate is waiting on us, or a candidate is not an open ticket', () => {
    expect(tie([t('x', 'outgoing'), t('y', null)])).toMatchObject({ decision: 'no_action', targetConversationId: null })
    expect(tie([])).toMatchObject({ decision: 'no_action' })
  })

  // AJ Metalware, 15 Dec 2026: our invoice was voted continue on one ticket and close on another, so it was linked to
  // neither and the client's request stayed open as unanswered.
  it('close vs continue, or close vs close, on different tickets links the reply but never closes', () => {
    const open = [t('x', 'outgoing'), t('y', 'incoming')]
    for (const [a, b] of [
      [v('continue', 'x'), v('close', 'y')],
      [v('close', 'x'), v('continue', 'y')],
      [v('close', 'x'), v('close', 'y')],
    ] as const) {
      expect(tie(open, a, b)).toEqual({
        decision: 'continue', targetConversationId: 'y', agreed: false, source: 'B', rule: TEAM_REPLY_TIE_BREAK_RULE,
      })
    }
  })

  it('leaves every other outcome unchanged', () => {
    const open = [t('x', 'incoming'), t('y', 'incoming')]
    for (const [a, b] of [
      [v('continue', 'x'), v('continue', 'x')], // agreed
      [v('continue', 'x'), v('close', 'x')], // same ticket: combineVotes already continues it
      [v('continue', 'x'), v('no_action')],
      [v('new'), v('no_action')],
    ] as const) {
      const final = combineVotes(a, b)
      expect(breakTeamReplyTie(final, a, b, open)).toBe(final)
    }
  })
})

describe('breakClientReopenTie (client messages only)', () => {
  const tie = (a: Vote, b: Vote) => breakClientReopenTie(combineVotes(a, b), a, b)

  // Horizon Khatkati, 25 Nov 2026: "Pls release today" was voted new by one model and reopen by the other, and was lost.
  it('new vs reopen reopens the ticket the reopen voter named, either way round', () => {
    expect(tie(v('new'), v('reopen', 'closed-1'))).toEqual({
      decision: 'reopen', targetConversationId: 'closed-1', agreed: false, source: 'B', rule: CLIENT_REOPEN_TIE_BREAK_RULE,
    })
    expect(tie(v('reopen', 'closed-1'), v('new'))).toMatchObject({ decision: 'reopen', targetConversationId: 'closed-1', source: 'A' })
  })

  it('leaves every other outcome unchanged', () => {
    for (const [a, b] of [
      [v('reopen', 'x'), v('reopen', 'x')],
      [v('reopen', 'x'), v('reopen', 'y')],
      [v('reopen', 'x'), v('no_action')],
      [v('reopen', 'x'), v('continue', 'y')],
      [v('new'), v('no_action')],
      [v('new'), v('new')],
    ] as const) {
      const final = combineVotes(a, b)
      expect(breakClientReopenTie(final, a, b)).toBe(final)
    }
  })
})
