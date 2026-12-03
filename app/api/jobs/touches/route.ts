import { assertCronAuth, jobHttpStatus, jobsWriteEnabled, type JobResult } from '@/lib/jobs/guard'
import { JOB, runTouchesJob, touchesMode } from '@/lib/touches/job'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Touches: first touch and holding reply on WhatsApp (specs/touches-v1.md). Cron every minute.
// Sends only when jobsWriteEnabled('touches') AND TOUCHES_MODE is shadow or live. Otherwise a dry run that lists the
// planned touches. A dry run labels with the rules only; ?classify=1 lets it call the model too (still sends nothing).
async function handle(req: Request): Promise<Response> {
  try {
    assertCronAuth(req)
  } catch (e) {
    if (e instanceof Response) return e
    throw e
  }
  const write = jobsWriteEnabled(JOB)
  const classify = new URL(req.url).searchParams.get('classify') === '1'
  try {
    const result: JobResult = await runTouchesJob({ write, now: new Date(), mode: touchesMode(), classify })
    return Response.json(result, { status: jobHttpStatus(result) })
  } catch (e) {
    const failed: JobResult = {
      job: JOB,
      dryRun: !write || touchesMode() === 'off',
      processed: 0,
      written: 0,
      errors: [e instanceof Error ? e.message : String(e)],
    }
    return Response.json(failed, { status: 500 })
  }
}

export const GET = handle
export const POST = handle
