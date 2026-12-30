import { runClientMessagesJob } from '@/lib/client-messages/job'
import { JOB } from '@/lib/client-messages/sending'
import { assertCronAuth, jobHttpStatus, jobsWriteEnabled, type JobResult } from '@/lib/jobs/guard'
import { teamsTellPerson } from '@/lib/teams/client-message-cards'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Client messages: sends the WhatsApp texts the team wrote and approved in the Teams chat, at their time
// (specs/client-messages.md). Cron every minute. Sends only when jobsWriteEnabled('client-messages') and settings
// 'client_messages_enabled' has the client. Otherwise a dry run that only counts what is due.
async function handle(req: Request): Promise<Response> {
  try {
    assertCronAuth(req)
  } catch (e) {
    if (e instanceof Response) return e
    throw e
  }
  const write = jobsWriteEnabled(JOB)
  try {
    const result = await runClientMessagesJob({ write, now: new Date() }, { tell: teamsTellPerson() })
    return Response.json(result, { status: jobHttpStatus(result) })
  } catch (e) {
    const failed: JobResult = { job: JOB, dryRun: !write, processed: 0, written: 0, errors: [e instanceof Error ? e.message : String(e)] }
    return Response.json(failed, { status: 500 })
  }
}

export const GET = handle
export const POST = handle
