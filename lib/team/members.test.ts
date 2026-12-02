import { describe, expect, it } from 'vitest'
import { findInternByEmail, parseInterns } from './members'

const A = '0f6a4c2e-1111-4a6b-9c1d-000000000001'
const B = '0f6a4c2e-1111-4a6b-9c1d-000000000002'

describe('parseInterns', () => {
  it('reads interns with teams_email (or email), lower-cased, and valid client ids only', () => {
    const value = JSON.stringify({
      office_numbers: [{ number: 'x', senior_va_id: 'va1' }],
      interns: [
        { name: 'Smriti', senior_va_id: 'va1', client_ids: [A, A, 'not-a-uuid', 7], teams_email: ' Smriti.V@Example.com ' },
        { name: 'Paras', senior_va_id: 'va2', client_ids: [B], teams_email: null },
        { name: 'Noor', client_ids: [B.toUpperCase()], email: 'noor@example.com' },
      ],
    })
    expect(parseInterns(value)).toEqual([
      { name: 'Smriti', email: 'smriti.v@example.com', seniorVaId: 'va1', clientIds: [A] },
      { name: 'Paras', email: null, seniorVaId: 'va2', clientIds: [B] },
      { name: 'Noor', email: 'noor@example.com', seniorVaId: null, clientIds: [B] },
    ])
  })

  it('never throws on a missing row, bad JSON or bad entries', () => {
    expect(parseInterns(null)).toEqual([])
    expect(parseInterns('{not json')).toEqual([])
    expect(parseInterns('[]')).toEqual([])
    expect(parseInterns(JSON.stringify({ interns: 'x' }))).toEqual([])
    expect(parseInterns(JSON.stringify({ interns: [null, 3, { client_ids: [A] }, { name: '  ' }] }))).toEqual([])
  })

  it('ignores an email without @', () => {
    expect(parseInterns(JSON.stringify({ interns: [{ name: 'X', teams_email: 'nobody' }] }))[0].email).toBeNull()
  })
})

describe('findInternByEmail', () => {
  const interns = parseInterns(
    JSON.stringify({
      interns: [
        { name: 'Praveen', client_ids: [A], teams_email: 'praveen@example.com' },
        { name: 'Praveen (shared)', client_ids: [B], teams_email: 'PRAVEEN@example.com' },
        { name: 'Paras', client_ids: [B] },
      ],
    }),
  )

  it('matches case-insensitively and merges clients of duplicate entries', () => {
    expect(findInternByEmail(interns, ' Praveen@Example.COM ')).toMatchObject({ name: 'Praveen', clientIds: [A, B] })
  })

  it('returns null for unknown or empty emails, and never matches an intern with no email', () => {
    expect(findInternByEmail(interns, 'someone@example.com')).toBeNull()
    expect(findInternByEmail(interns, '')).toBeNull()
    expect(findInternByEmail(interns, null)).toBeNull()
  })
})
