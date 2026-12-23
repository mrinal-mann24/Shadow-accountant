import 'server-only'
import { generateObject } from 'ai'
import { getModel, type ModelSlot } from '@/lib/ai/openrouter'
import { MODEL_TIMEOUT_MS } from '@/lib/council/vote'
import { CHECK_SYSTEM_PROMPT } from './prompt'
import { checkVoteSchema, type CheckVote } from './types'

export type CheckVoteFn = (which: ModelSlot, prompt: string) => Promise<CheckVote>

/** One structured answer from one model, single attempt with a timeout. The job retries once. */
export const askCheckModel: CheckVoteFn = async (which, prompt) => {
  const { object } = await generateObject({
    model: getModel(which),
    schema: checkVoteSchema,
    schemaName: 'ticket_check',
    system: CHECK_SYSTEM_PROMPT,
    prompt,
    temperature: 0,
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
  })
  return object
}
