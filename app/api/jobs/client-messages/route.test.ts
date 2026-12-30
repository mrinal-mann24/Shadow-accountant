import { beforeEach, describe, expect, it, vi } from 'vitest'

const run = vi.fn()
vi.mock('@/lib/client-messages/job', () => ({ runClientMessagesJob: (...a: unknown[]) => run(...a) }))
vi.mock('@/lib/teams/client-message-cards', () => ({ teamsTellPerson: () => vi.fn() }))

import { GET } from './route'

const call = (auth?: string) => GET(new Request('http://localhost/api/jobs/client-messages', auth ? { headers: { authorization: auth } } : {}))

beforeEach(() => {
  run.mockReset().mockResolvedValue({ job: 'client-messages', dryRun: true, processed: 0, written: 0, errors: [] })
  vi.stubEnv('CRON_SECRET', 's3cret')
  vi.stubEnv('JOBS_WRITE_ENABLED', 'true')
  vi.stubEnv('JOBS_WRITE_ONLY', 'touches')
  return () => vi.unstubAllEnvs()
})

describe('/api/jobs/client-messages', () => {
  it('needs the cron secret', async () => {
    expect((await call()).status).toBe(401)
    expect((await call('Bearer nope')).status).toBe(401)
    expect(run).not.toHaveBeenCalled()
  })

  it('is a dry run until the job is named in JOBS_WRITE_ONLY', async () => {
    expect((await call('Bearer s3cret')).status).toBe(200)
    expect(run.mock.calls[0][0]).toMatchObject({ write: false })
    vi.stubEnv('JOBS_WRITE_ONLY', 'touches, client-messages')
    await call('Bearer s3cret')
    expect(run.mock.calls[1][0]).toMatchObject({ write: true })
  })

  it('a run that throws is a 500', async () => {
    run.mockRejectedValue(new Error('settings: down'))
    expect((await call('Bearer s3cret')).status).toBe(500)
  })
})
