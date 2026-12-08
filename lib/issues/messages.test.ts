import { describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import { CHECK_FORM, issueInputMessage } from './messages'
import { newIssueInputSchema, TITLE_MIN } from './types'

function messageFor(input: unknown): string {
  const r = newIssueInputSchema.safeParse(input)
  if (r.success) throw new Error('expected a failed parse')
  return issueInputMessage(r.error)
}

describe('issueInputMessage', () => {
  it('names the problem with the title', () => {
    expect(messageFor({ type: 'bug', title: 'ab' })).toBe(`Give the issue a title of at least ${TITLE_MIN} characters.`)
    expect(messageFor({ type: 'bug', title: 'x'.repeat(121) })).toBe('Keep the title to 120 characters or fewer.')
    expect(messageFor({ type: 'bug' })).toBe('Give the issue a title.')
  })

  it('names the problem with the other fields', () => {
    expect(messageFor({ type: 'bug', title: 'A good title', description: 'x'.repeat(4001) })).toBe('Keep the description to 4,000 characters or fewer.')
    expect(messageFor({ type: 'task', title: 'A good title' })).toBe('Pick Bug, Idea or Question.')
    expect(messageFor({ type: 'bug', title: 'A good title', area: 'mars' })).toBe('Pick where the issue is.')
    expect(messageFor({ type: 'bug', title: 'A good title', severity: 'huge' })).toBe('Pick how serious the bug is.')
  })

  it('falls back to a general sentence', () => {
    expect(messageFor(null)).toBe(CHECK_FORM)
    expect(issueInputMessage(new ZodError([]))).toBe(CHECK_FORM)
  })
})
