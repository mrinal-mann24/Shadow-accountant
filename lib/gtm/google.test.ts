import { createVerify, generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type GoogleModule = typeof import('./google')

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

const EMAIL = 'gtm-bot@test-project.iam.gserviceaccount.com'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const ENV_KEYS = ['GOOGLE_SERVICE_ACCOUNT_EMAIL', 'GOOGLE_SERVICE_ACCOUNT_KEY', 'GTM_SHEET_ID'] as const

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function tokenOk(): Response {
  return json({ access_token: 'test-access-token', expires_in: 3600, token_type: 'Bearer' })
}

// Routes the token call to a fixed reply and every Sheets call to the given handler.
function mockFetch(sheetsReply: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    if (url === TOKEN_URL) return tokenOk()
    return sheetsReply(url, init)
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function sheetsCalls(fn: ReturnType<typeof mockFetch>) {
  return fn.mock.calls.filter(([url]) => String(url) !== TOKEN_URL)
}

let saved: Record<string, string | undefined>
let g: GoogleModule

beforeEach(async () => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  for (const k of ENV_KEYS) delete process.env[k]
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = EMAIL
  process.env.GOOGLE_SERVICE_ACCOUNT_KEY = privateKey
  vi.resetModules() // fresh module, so the token cache starts empty
  g = await import('./google')
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('settings', () => {
  it('throws GtmNotConnectedError when the settings are missing', async () => {
    delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY
    const fn = mockFetch(() => json({}))
    expect(g.isSheetConfigured()).toBe(false)
    await expect(g.readTabs(['Leads'])).rejects.toBeInstanceOf(g.GtmNotConnectedError)
    await expect(g.readTabs(['Leads'])).rejects.toThrow(/GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_KEY/)
    expect(fn).not.toHaveBeenCalled()
  })

  it('needs the email when the key is a plain PEM', async () => {
    delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL
    mockFetch(() => json({}))
    expect(g.isSheetConfigured()).toBe(false)
    expect(g.serviceAccountEmail()).toBeNull()
    await expect(g.writeCells([{ range: 'A1', value: 'x' }])).rejects.toBeInstanceOf(g.GtmNotConnectedError)
  })

  it('reports configured and the email when both are set', () => {
    expect(g.isSheetConfigured()).toBe(true)
    expect(g.serviceAccountEmail()).toBe(EMAIL)
  })

  it('uses the default Sheet id, a trimmed override, and rejects a bad id', () => {
    expect(g.gtmSheetId()).toBe(g.DEFAULT_GTM_SHEET_ID)
    process.env.GTM_SHEET_ID = '  abcdefghijklmnopqrstuvwxyz_-0123  '
    expect(g.gtmSheetId()).toBe('abcdefghijklmnopqrstuvwxyz_-0123')
    process.env.GTM_SHEET_ID = 'short'
    expect(() => g.gtmSheetId()).toThrow(g.GtmSheetError)
    process.env.GTM_SHEET_ID = '../../etc/passwd/aaaaaaaaaaaaaaaaaaaa'
    try {
      g.gtmSheetId()
      expect.unreachable()
    } catch (err) {
      expect((err as InstanceType<GoogleModule['GtmSheetError']>).status).toBe(500)
    }
  })
})

describe('auth', () => {
  it('signs an RS256 JWT with the right claims and exchanges it at the token URL', async () => {
    const fn = mockFetch(() => json({ valueRanges: [] }))
    const before = Math.floor(Date.now() / 1000)
    await g.readTabs(['Leads'])

    const tokenCall = fn.mock.calls.find(([url]) => String(url) === TOKEN_URL)
    expect(tokenCall).toBeDefined()
    const init = tokenCall![1] as RequestInit
    expect(init.method).toBe('POST')
    expect(init.cache).toBe('no-store')
    expect(init.redirect).toBe('error')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    const form = new URLSearchParams(String(init.body))
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')

    const [h, c, s] = form.get('assertion')!.split('.')
    const verifier = createVerify('RSA-SHA256')
    verifier.update(`${h}.${c}`)
    verifier.end()
    expect(verifier.verify(publicKey, Buffer.from(s, 'base64url'))).toBe(true)

    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString())
    expect(claims.iss).toBe(EMAIL)
    expect(claims.scope).toBe('https://www.googleapis.com/auth/spreadsheets')
    expect(claims.aud).toBe(TOKEN_URL)
    expect(claims.iat).toBeGreaterThanOrEqual(before)
    expect(claims.exp - claims.iat).toBe(3600)

    const [, sheetInit] = sheetsCalls(fn)[0]
    expect((sheetInit as RequestInit).headers).toMatchObject({ Authorization: 'Bearer test-access-token' })
  })

  it('caches the token across calls and refreshes it 60 s before expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const fn = mockFetch(() => json({ valueRanges: [] }))
    await g.readTabs(['Leads'])
    await g.readTabs(['Leads'])
    await g.writeCells([{ range: "'Leads'!A2", value: 'x' }])
    const tokenCalls = () => fn.mock.calls.filter(([url]) => String(url) === TOKEN_URL).length
    expect(tokenCalls()).toBe(1)

    vi.setSystemTime(Date.now() + (3600 - 61) * 1000)
    await g.readTabs(['Leads'])
    expect(tokenCalls()).toBe(1)

    vi.setSystemTime(Date.now() + 2000)
    await g.readTabs(['Leads'])
    expect(tokenCalls()).toBe(2)
  })

  it('accepts a PEM with literal \\n sequences', async () => {
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY = privateKey.replace(/\n/g, '\\n')
    expect(process.env.GOOGLE_SERVICE_ACCOUNT_KEY).not.toContain('\n')
    const fn = mockFetch(() => json({ valueRanges: [] }))
    await expect(g.readTabs(['Leads'])).resolves.toEqual([[]])
    expect(fn).toHaveBeenCalled()
  })

  it('accepts the whole JSON key file, with the email var unset', async () => {
    delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY = JSON.stringify({
      type: 'service_account',
      client_email: 'json-bot@test-project.iam.gserviceaccount.com',
      private_key: privateKey,
    })
    expect(g.isSheetConfigured()).toBe(true)
    expect(g.serviceAccountEmail()).toBe('json-bot@test-project.iam.gserviceaccount.com')
    const fn = mockFetch(() => json({ valueRanges: [] }))
    await g.readTabs(['Leads'])
    const tokenCall = fn.mock.calls.find(([url]) => String(url) === TOKEN_URL)!
    const assertion = new URLSearchParams(String((tokenCall[1] as RequestInit).body)).get('assertion')!
    const claims = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString())
    expect(claims.iss).toBe('json-bot@test-project.iam.gserviceaccount.com')
  })

  it('turns a bad key into a 500 without echoing it', async () => {
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY = '-----BEGIN PRIVATE KEY-----\\nnot-a-real-key\\n-----END PRIVATE KEY-----'
    const fn = mockFetch(() => json({}))
    const err = await g.readTabs(['Leads']).catch((e) => e)
    expect(err).toBeInstanceOf(g.GtmSheetError)
    expect(err.status).toBe(500)
    expect(err.message).toBe('The Google service account key is not valid.')
    expect(fn).not.toHaveBeenCalled()
  })

  it('turns a broken JSON key file into a 500', async () => {
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY = '{ not json'
    mockFetch(() => json({}))
    await expect(g.readTabs(['Leads'])).rejects.toMatchObject({ status: 500 })
  })

  it('turns a rejected token exchange into the bad key error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, 400)),
    )
    await expect(g.readTabs(['Leads'])).rejects.toMatchObject({
      status: 500,
      message: 'The Google service account key is not valid.',
    })
  })
})

describe('error mapping', () => {
  async function failWith(reply: () => Response | Promise<Response>) {
    mockFetch(reply)
    const err = await g.readTabs(['Leads']).catch((e) => e)
    expect(err).toBeInstanceOf(g.GtmSheetError)
    expect(JSON.stringify({ m: err.message })).not.toContain('test-access-token')
    return err as { status: number; message: string }
  }

  it('maps a network error to 502', async () => {
    const err = await failWith(() => {
      throw new TypeError('fetch failed')
    })
    expect(err.status).toBe(502)
  })

  it('maps a timeout to 502', async () => {
    const err = await failWith(() => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })
    expect(err.status).toBe(502)
    expect(err.message).toMatch(/did not respond in time/)
  })

  it.each([401, 403])('maps %i to 403 with the share hint', async (status) => {
    const err = await failWith(() => json({ error: { code: status, message: 'The caller does not have permission' } }, status))
    expect(err.status).toBe(403)
    expect(err.message).toBe(`The service account cannot open the Sheet. Share the Sheet with ${EMAIL} as Editor.`)
  })

  it('maps 404 to 404', async () => {
    const err = await failWith(() => json({ error: { code: 404, message: 'Requested entity was not found.' } }, 404))
    expect(err).toMatchObject({
      status: 404,
      message: 'The Sheet or tab was not found. Check GTM_SHEET_ID and the tab names.',
    })
  })

  it('maps a missing tab (400 Unable to parse range) to 404', async () => {
    const err = await failWith(() => json({ error: { code: 400, message: "Unable to parse range: 'Nope'" } }, 400))
    expect(err.status).toBe(404)
  })

  it('maps 429 to 429', async () => {
    const err = await failWith(() => json({ error: { code: 429, message: 'Quota exceeded' } }, 429))
    expect(err).toMatchObject({ status: 429, message: 'Google is rate limiting Shadow GTM. Try again in a minute.' })
  })

  it("maps anything else to 502 with Google's message", async () => {
    const err = await failWith(() => json({ error: { code: 500, message: 'Internal error encountered.' } }, 500))
    expect(err).toMatchObject({ status: 502, message: 'Internal error encountered.' })
  })
})

describe('readTabs', () => {
  it('asks for every tab quoted, formatted, by rows, and returns string grids in order', async () => {
    const fn = mockFetch(() =>
      json({
        spreadsheetId: g.DEFAULT_GTM_SHEET_ID,
        valueRanges: [
          { range: "'Leads'!A1:C2", majorDimension: 'ROWS', values: [['Name', 'Calls', 'Won'], ['Ravi', 3, true]] },
          { range: "'Owner''s Log'!A1:Z1000", majorDimension: 'ROWS' },
        ],
      }),
    )
    const result = await g.readTabs(['Leads', "Owner's Log"])
    expect(result).toEqual([[['Name', 'Calls', 'Won'], ['Ravi', '3', 'true']], []])

    const [[url, init]] = sheetsCalls(fn)
    const u = new URL(String(url))
    expect(u.origin + u.pathname).toBe(
      `https://sheets.googleapis.com/v4/spreadsheets/${g.DEFAULT_GTM_SHEET_ID}/values:batchGet`,
    )
    expect(u.searchParams.getAll('ranges')).toEqual(["'Leads'", "'Owner''s Log'"])
    expect(u.searchParams.get('valueRenderOption')).toBe('FORMATTED_VALUE')
    expect(u.searchParams.get('majorDimension')).toBe('ROWS')
    expect((init as RequestInit).method).toBe('GET')
    expect((init as RequestInit).cache).toBe('no-store')
    expect((init as RequestInit).redirect).toBe('error')
  })

  it('makes no call for an empty list', async () => {
    const fn = mockFetch(() => json({}))
    await expect(g.readTabs([])).resolves.toEqual([])
    expect(fn).not.toHaveBeenCalled()
  })
})

describe('writeCells', () => {
  it('sends a batchUpdate with RAW input', async () => {
    const fn = mockFetch(() => json({ totalUpdatedCells: 2 }))
    await g.writeCells([
      { range: "'Leads'!B5", value: '=IMPORTXML("x")' },
      { range: "'Leads'!C5", value: 'Called' },
    ])
    const [[url, init]] = sheetsCalls(fn)
    expect(String(url)).toBe(`https://sheets.googleapis.com/v4/spreadsheets/${g.DEFAULT_GTM_SHEET_ID}/values:batchUpdate`)
    expect((init as RequestInit).method).toBe('POST')
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.valueInputOption).toBe('RAW')
    expect(body.data).toEqual([
      { range: "'Leads'!B5", majorDimension: 'ROWS', values: [['=IMPORTXML("x")']] },
      { range: "'Leads'!C5", majorDimension: 'ROWS', values: [['Called']] },
    ])
  })

  it('makes no call for no cells', async () => {
    const fn = mockFetch(() => json({}))
    await g.writeCells([])
    expect(fn).not.toHaveBeenCalled()
  })
})

describe('appendRow', () => {
  it('appends RAW with INSERT_ROWS and returns the row number', async () => {
    const fn = mockFetch(() => json({ updates: { updatedRange: "'Sheet1'!A178:Z178", updatedRows: 1 } }))
    await expect(g.appendRow('Sheet1', ['Ravi', 'Pune'])).resolves.toBe(178)
    const [[url, init]] = sheetsCalls(fn)
    const u = new URL(String(url))
    expect(decodeURIComponent(u.pathname)).toBe(
      `/v4/spreadsheets/${g.DEFAULT_GTM_SHEET_ID}/values/'Sheet1'!A1:append`,
    )
    expect(u.searchParams.get('valueInputOption')).toBe('RAW')
    expect(u.searchParams.get('insertDataOption')).toBe('INSERT_ROWS')
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ majorDimension: 'ROWS', values: [['Ravi', 'Pune']] })
  })

  it('handles a tab name with "!" and a single-cell range', async () => {
    mockFetch(() => json({ updates: { updatedRange: "'Hot! Leads'!A9" } }))
    await expect(g.appendRow('Hot! Leads', ['x'])).resolves.toBe(9)
  })

  it('throws 502 when Google does not say which row', async () => {
    mockFetch(() => json({ updates: {} }))
    await expect(g.appendRow('Sheet1', ['x'])).rejects.toMatchObject({ status: 502 })
  })
})

describe('a1', () => {
  it('quotes the tab and builds column letters', () => {
    expect(g.a1('Sheet1', 13, 12)).toBe("'Sheet1'!N12")
    expect(g.a1('Sheet1', 0, 1)).toBe("'Sheet1'!A1")
    expect(g.a1('Sheet1', 25, 2)).toBe("'Sheet1'!Z2")
    expect(g.a1('Sheet1', 26, 3)).toBe("'Sheet1'!AA3")
    expect(g.a1('Sheet1', 27, 3)).toBe("'Sheet1'!AB3")
    expect(g.a1('Sheet1', 51, 3)).toBe("'Sheet1'!AZ3")
    expect(g.a1('Sheet1', 52, 3)).toBe("'Sheet1'!BA3")
    expect(g.a1('Sheet1', 701, 4)).toBe("'Sheet1'!ZZ4")
    expect(g.a1('Sheet1', 702, 4)).toBe("'Sheet1'!AAA4")
    expect(g.a1("Owner's Log", 1, 5)).toBe("'Owner''s Log'!B5")
  })

  it('rejects a bad column or row', () => {
    expect(() => g.a1('Sheet1', -1, 1)).toThrow(RangeError)
    expect(() => g.a1('Sheet1', 0, 0)).toThrow(RangeError)
    expect(() => g.a1('Sheet1', 1.5, 1)).toThrow(RangeError)
  })
})
