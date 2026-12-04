import 'server-only'
// Server only. A small Google Sheets v4 REST client for Shadow GTM, signed in as a Google service account.
// Settings are read at call time (never at import) so the build works with no env set.
// The key and the access token are never logged, returned or put in an error message.
import { createHash, createSign } from 'node:crypto'

export const DEFAULT_GTM_SHEET_ID = '1pli8V0k4dUD2waTKnC2QQ5qZLElpOAVOkFSRxJSC-Aw'

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets'
const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets'
const TIMEOUT_MS = 20_000
const TOKEN_LIFETIME_S = 3600
const TOKEN_EARLY_REFRESH_MS = 60_000
const SHEET_ID_RE = /^[A-Za-z0-9_-]{20,100}$/
const BAD_KEY_MESSAGE = 'The Google service account key is not valid.'

export class GtmNotConnectedError extends Error {
  constructor() {
    super(
      'Shadow GTM is not connected to the Google Sheet yet: GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_KEY are not set on the server.',
    )
    this.name = 'GtmNotConnectedError'
  }
}

export class GtmSheetError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'GtmSheetError'
  }
}

type Credentials = { email: string; key: string }

// Turns literal "\n" sequences (common when a PEM is pasted into a single-line env var) into real newlines.
function normaliseKey(raw: string): string {
  let key = raw.trim()
  if (key.length >= 2 && key.startsWith('"') && key.endsWith('"')) key = key.slice(1, -1)
  return key.replace(/\\r\\n|\\n/g, '\n')
}

// GOOGLE_SERVICE_ACCOUNT_KEY may hold the PEM private key, or the whole JSON key file (starts with "{").
// With the JSON form, client_email comes from the file and GOOGLE_SERVICE_ACCOUNT_EMAIL is optional.
function readCredentials(): Credentials {
  const rawKey = (process.env.GOOGLE_SERVICE_ACCOUNT_KEY ?? '').trim()
  let email = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ?? '').trim()
  let key = rawKey
  if (rawKey.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawKey)
    } catch {
      throw new GtmSheetError(BAD_KEY_MESSAGE, 500)
    }
    const file = (parsed ?? {}) as { private_key?: unknown; client_email?: unknown }
    key = typeof file.private_key === 'string' ? file.private_key : ''
    if (typeof file.client_email === 'string' && file.client_email.trim()) email = file.client_email.trim()
    if (!key) throw new GtmSheetError(BAD_KEY_MESSAGE, 500)
  }
  if (!rawKey || !email) throw new GtmNotConnectedError()
  return { email, key: normaliseKey(key) }
}

export function isSheetConfigured(): boolean {
  const rawKey = (process.env.GOOGLE_SERVICE_ACCOUNT_KEY ?? '').trim()
  if (!rawKey) return false
  if (rawKey.startsWith('{')) return true
  return Boolean((process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ?? '').trim())
}

export function serviceAccountEmail(): string | null {
  try {
    return readCredentials().email
  } catch {
    const email = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ?? '').trim()
    return email || null
  }
}

export function gtmSheetId(): string {
  const id = (process.env.GTM_SHEET_ID ?? '').trim() || DEFAULT_GTM_SHEET_ID
  if (!SHEET_ID_RE.test(id)) throw new GtmSheetError('GTM_SHEET_ID is not a valid Google Sheet id.', 500)
  return id
}

function quoteTab(tab: string): string {
  return `'${tab.replace(/'/g, "''")}'`
}

function columnLetters(col: number): string {
  let n = col + 1
  let letters = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    letters = String.fromCharCode(65 + rem) + letters
    n = Math.floor((n - 1) / 26)
  }
  return letters
}

// A1 reference for one cell. col is 0-based, row is 1-based: a('Sheet1', 13, 12) -> "'Sheet1'!N12".
export function a1(tab: string, col: number, row: number): string {
  if (!Number.isInteger(col) || col < 0) throw new RangeError('Column must be a whole number from 0.')
  if (!Number.isInteger(row) || row < 1) throw new RangeError('Row must be a whole number from 1.')
  return `${quoteTab(tab)}!${columnLetters(col)}${row}`
}

// ---------- Auth ----------

let cachedToken: { token: string; expiresAt: number; fingerprint: string } | null = null

function fingerprint(creds: Credentials): string {
  return createHash('sha256').update(`${creds.email}\n${creds.key}`).digest('hex')
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url')
}

function signJwt(creds: Credentials): string {
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', typ: 'JWT' }
  const claims = { iss: creds.email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + TOKEN_LIFETIME_S }
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`
  try {
    const signer = createSign('RSA-SHA256')
    signer.update(unsigned)
    signer.end()
    return `${unsigned}.${base64url(signer.sign(creds.key))}`
  } catch {
    throw new GtmSheetError(BAD_KEY_MESSAGE, 500)
  }
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new GtmSheetError('Google did not respond in time. Try again in a minute.', 502)
    }
    throw new GtmSheetError('Shadow GTM could not reach Google. Check the network and try again.', 502)
  }
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

function googleMessage(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  const b = body as { error?: unknown; error_description?: unknown }
  if (b.error && typeof b.error === 'object') {
    const msg = (b.error as { message?: unknown }).message
    if (typeof msg === 'string') return msg
  }
  if (typeof b.error_description === 'string') return b.error_description
  if (typeof b.error === 'string') return b.error
  return ''
}

async function accessToken(): Promise<string> {
  const creds = readCredentials()
  const print = fingerprint(creds)
  if (cachedToken && cachedToken.fingerprint === print && Date.now() < cachedToken.expiresAt - TOKEN_EARLY_REFRESH_MS) {
    return cachedToken.token
  }
  const assertion = signJwt(creds)
  const res = await send(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  })
  const body = await readJson(res)
  if (!res.ok) {
    if (res.status === 429) throw new GtmSheetError('Google is rate limiting Shadow GTM. Try again in a minute.', 429)
    // Google answers 400 invalid_grant when the key and the email do not match, or the key was deleted.
    if (res.status >= 400 && res.status < 500) throw new GtmSheetError(BAD_KEY_MESSAGE, 500)
    throw new GtmSheetError(googleMessage(body) || `Google sign-in failed (status ${res.status}).`, 502)
  }
  const data = (body ?? {}) as { access_token?: unknown; expires_in?: unknown }
  if (typeof data.access_token !== 'string' || !data.access_token) {
    throw new GtmSheetError('Google sign-in did not return an access token.', 502)
  }
  const expiresIn = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : TOKEN_LIFETIME_S
  cachedToken = { token: data.access_token, expiresAt: Date.now() + expiresIn * 1000, fingerprint: print }
  return data.access_token
}

// ---------- Sheets calls ----------

async function sheets(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<unknown> {
  const url = `${SHEETS_BASE}/${gtmSheetId()}${path}`
  const token = await accessToken()
  const res = await send(url, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const body = await readJson(res)
  if (res.ok) return body

  const message = googleMessage(body)
  if (res.status === 401) cachedToken = null
  if (res.status === 401 || res.status === 403) {
    const email = serviceAccountEmail() ?? 'the service account'
    throw new GtmSheetError(`The service account cannot open the Sheet. Share the Sheet with ${email} as Editor.`, 403)
  }
  // A missing tab comes back as 400 "Unable to parse range", so treat it like a 404.
  if (res.status === 404 || (res.status === 400 && /unable to parse range/i.test(message))) {
    throw new GtmSheetError('The Sheet or tab was not found. Check GTM_SHEET_ID and the tab names.', 404)
  }
  if (res.status === 429) throw new GtmSheetError('Google is rate limiting Shadow GTM. Try again in a minute.', 429)
  throw new GtmSheetError(message || `Google Sheets returned an error (status ${res.status}).`, 502)
}

// Reads whole tabs. One 2D string array per tab, in the same order; an empty tab gives [].
export async function readTabs(tabs: string[]): Promise<string[][][]> {
  if (tabs.length === 0) return []
  const query = [
    ...tabs.map((tab) => `ranges=${encodeURIComponent(quoteTab(tab))}`),
    'valueRenderOption=FORMATTED_VALUE',
    'majorDimension=ROWS',
  ].join('&')
  const body = (await sheets(`/values:batchGet?${query}`, { method: 'GET' })) as { valueRanges?: unknown } | null
  const ranges = Array.isArray(body?.valueRanges) ? (body.valueRanges as { values?: unknown }[]) : []
  return tabs.map((_, i) => {
    const values = ranges[i]?.values
    if (!Array.isArray(values)) return []
    return values.map((row) => (Array.isArray(row) ? row.map((cell) => (cell == null ? '' : String(cell))) : []))
  })
}

// Writes single cells. RAW, so typed text is stored as text and never becomes a formula.
export async function writeCells(cells: { range: string; value: string }[]): Promise<void> {
  if (cells.length === 0) return
  await sheets('/values:batchUpdate', {
    method: 'POST',
    body: {
      valueInputOption: 'RAW',
      data: cells.map((cell) => ({ range: cell.range, majorDimension: 'ROWS', values: [[cell.value]] })),
    },
  })
}

// Appends one row at the end of the tab and returns its 1-based row number.
export async function appendRow(tab: string, values: string[]): Promise<number> {
  const range = encodeURIComponent(`${quoteTab(tab)}!A1`)
  const body = (await sheets(`/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: 'POST',
    body: { majorDimension: 'ROWS', values: [values] },
  })) as { updates?: { updatedRange?: unknown } } | null
  const updated = body?.updates?.updatedRange
  const cellPart = typeof updated === 'string' ? updated.slice(updated.lastIndexOf('!') + 1) : ''
  const match = /^\$?[A-Z]+\$?(\d+)/i.exec(cellPart)
  if (!match) throw new GtmSheetError('Google did not say which row was added.', 502)
  return Number(match[1])
}
