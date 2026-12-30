import 'server-only'
import { jobsWriteEnabled } from '@/lib/jobs/guard'
import { periskopeSender, sendPhoneFromEnv } from '@/lib/touches/sender'

export const JOB = 'client-messages'
export const SENDING_OFF = 'Shadow cannot send WhatsApp messages right now. Please message the client yourself.'

/** Why no message could go at all (job not allowed to write, no key, bad number), or null. Asked before offering a card too. */
export function sendingProblem(): string | null {
  return jobsWriteEnabled(JOB) && !periskopeSender().check?.() && sendPhoneFromEnv() !== 'invalid' ? null : SENDING_OFF
}
