import { afterEach, describe, expect, it, vi } from 'vitest'

const run = vi.fn()
vi.mock('@/lib/ticket-check/job', () => ({ runTicketCheckJob: (o: unknown) => run(o) }))

import { GET, POST } from './route'

const req = (query = '', auth = 'Bearer abc') =>
  new Request(`http://localhost/api/jobs/ticket-check${query}`, { headers: { authorization: auth } })
const ok = { job: 'ticket-check', dryRun: true, processed: 2, written: 0, errors: ['t1: x'] }

afterEach(() => {
  vi.unstubAllEnvs()
  run.mockReset()
})

describe('/api/jobs/ticket-check', () => {
  it('refuses a wrong secret and never starts', async () => {
    vi.stubEnv('CRON_SECRET', 'abc')
    expect((await GET(req('', 'Bearer nope'))).status).toBe(401)
    expect(run).not.toHaveBeenCalled()
  })

  it('is a dry run unless this job is listed for writing', async () => {
    vi.stubEnv('CRON_SECRET', 'abc')
    run.mockResolvedValue(ok)
    vi.stubEnv('JOBS_WRITE_ENABLED', 'true')
    vi.stubEnv('JOBS_WRITE_ONLY', 'council')
    await POST(req())
    expect(run).toHaveBeenLastCalledWith({ write: false, clientIds: undefined })
    vi.stubEnv('JOBS_WRITE_ONLY', 'council,ticket-check')
    await POST(req('?clientIds=a,%20b'))
    expect(run).toHaveBeenLastCalledWith({ write: true, clientIds: ['a', 'b'] })
  })

  it('answers 200 with some failed tickets, 500 when nothing worked or it crashed', async () => {
    vi.stubEnv('CRON_SECRET', 'abc')
    run.mockResolvedValueOnce(ok)
    expect((await GET(req())).status).toBe(200)
    run.mockResolvedValueOnce({ ...ok, fatal: true })
    expect((await GET(req())).status).toBe(500)
    run.mockRejectedValueOnce(new Error('db down'))
    const res = await GET(req())
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({ job: 'ticket-check', fatal: true, errors: ['db down'] })
  })
})
