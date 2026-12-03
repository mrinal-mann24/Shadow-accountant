import { assertCronAuth, jobHttpStatus, jobsWriteEnabled, type JobResult } from '@/lib/jobs/guard'
import { JOB, nudgesMode, runNudgesJob } from '@/lib/touches/nudge-job'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Nudges: a WhatsApp reminder when a client has not responded 1 office hour after a document ask, then a Teams alert
// (specs/pilot-changes-2026-12-03.md part 4). Cron every 5 minutes.
// Sends only when jobsWriteEnabled('nudges') AND NUDGES_MODE is shadow or live. Otherwise a dry run that lists the
// planned nudges in the items' own wording; ?phrase=1 lets it call the model for the wording (still sends nothing).
async function handle(req: Request): Promise<Response> {
  try {
    assertCronAuth(req)
  } catch (e) {
    if (e instanceof Response) return e
    throw e
  }
  const write = jobsWriteEnabled(JOB)
  const phrase = new URL(req.url).searchParams.get('phrase') === '1'
  try {
    const result: JobResult = await runNudgesJob({ write, now: new Date(), mode: nudgesMode(), phrase })
    return Response.json(result, { status: jobHttpStatus(result) })
  } catch (e) {
    const failed: JobResult = {
      job: JOB,
      dryRun: !write || nudgesMode() === 'off',
      processed: 0,
      written: 0,
      errors: [e instanceof Error ? e.message : String(e)],
    }
    return Response.json(failed, { status: 500 })
  }
}

export const GET = handle
export const POST = handle
