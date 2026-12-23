import { assertCronAuth, jobsWriteEnabled, type JobResult } from '@/lib/jobs/guard'
import { runTicketCheckJob } from '@/lib/ticket-check/job'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Evening ticket check (specs/evening-ticket-check.md). Called by n8n at 5:38 PM, Monday to Friday (between two
// council runs); not a Vercel cron.
// Dry-run unless jobsWriteEnabled('ticket-check'): a dry run still asks both models (two calls per open ticket) and
// reports what it would close. Optional ?clientIds=a,b to check only those clients.
// 200 also when some tickets failed: the answer lists them and n8n still needs the rest. 500 when nothing worked.
async function handle(req: Request): Promise<Response> {
  try {
    assertCronAuth(req)
  } catch (e) {
    if (e instanceof Response) return e
    throw e
  }
  const write = jobsWriteEnabled('ticket-check')
  const ids = new URL(req.url).searchParams
    .get('clientIds')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  try {
    const result = await runTicketCheckJob({ write, clientIds: ids?.length ? ids : undefined })
    return Response.json(result, { status: result.fatal ? 500 : 200 })
  } catch (e) {
    const failed: JobResult = {
      job: 'ticket-check',
      dryRun: !write,
      processed: 0,
      written: 0,
      errors: [e instanceof Error ? e.message : String(e)],
      fatal: true,
    }
    return Response.json(failed, { status: 500 })
  }
}

export const GET = handle
export const POST = handle
