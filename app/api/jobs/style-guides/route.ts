import { assertCronAuth, jobHttpStatus, jobsWriteEnabled, type JobResult } from '@/lib/jobs/guard'
import { JOB, runStyleGuideJob } from '@/lib/reply/guide-job'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Daily style guide refresh for the Suggested reply pilot clients (AI reply drafts). Dry-run unless
// jobsWriteEnabled('style-guides'): a dry run lists the clients that are due and makes no model calls.
// Optional ?clientIds=a,b (only those pilot clients) and ?force=1 (rebuild even when the guide is recent).
async function handle(req: Request): Promise<Response> {
  try {
    assertCronAuth(req)
  } catch (e) {
    if (e instanceof Response) return e
    throw e
  }
  const params = new URL(req.url).searchParams
  const ids = params
    .get('clientIds')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const write = jobsWriteEnabled(JOB)
  try {
    const result: JobResult = await runStyleGuideJob({
      write,
      now: new Date(),
      clientIds: ids && ids.length > 0 ? ids : undefined,
      force: params.get('force') === '1',
    })
    return Response.json(result, { status: jobHttpStatus(result) })
  } catch (e) {
    const failed: JobResult = { job: JOB, dryRun: !write, processed: 0, written: 0, errors: [e instanceof Error ? e.message : String(e)] }
    return Response.json(failed, { status: 500 })
  }
}

export const GET = handle
export const POST = handle
