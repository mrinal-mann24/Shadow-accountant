// User-facing text for invalid issue input. Shared by the report sheet (checks before sending) and the server action
// (checks again), so both say the same thing. Pure and client-safe.
import type { ZodError } from 'zod'
import { DESCRIPTION_MAX, TITLE_MAX } from './types'

export const CHECK_FORM = 'Check the form and try again.'

/** One plain sentence for the first problem in a failed newIssueInputSchema parse. */
export function issueInputMessage(error: ZodError): string {
  const issue = error.issues[0]
  if (!issue) return CHECK_FORM
  switch (issue.path[0]) {
    case 'title':
      // The minimum-length refine carries its own message; anything else on the title is the maximum or a non-string.
      if (issue.code === 'custom') return issue.message
      if (issue.code === 'too_big') return `Keep the title to ${TITLE_MAX} characters or fewer.`
      return 'Give the issue a title.'
    case 'description':
      return `Keep the description to ${DESCRIPTION_MAX.toLocaleString('en-IN')} characters or fewer.`
    case 'type':
      return 'Pick Bug, Idea or Question.'
    case 'area':
      return 'Pick where the issue is.'
    case 'severity':
      return 'Pick how serious the bug is.'
    default:
      return CHECK_FORM
  }
}
