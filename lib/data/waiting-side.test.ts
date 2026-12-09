import { describe, expect, it } from 'vitest'
import { clientsWaitingOnUs, type TurnFields } from './waiting-side'

const unpaid = { period: '2026-11-01', quote: 'QT-1', paidAt: null }
const t = (clientId: string, o: Partial<TurnFields> = {}) => ({
  clientId,
  status: 'open',
  openedBy: 'incoming',
  lastMessageDirection: 'incoming',
  ...o,
})

describe('clientsWaitingOnUs', () => {
  it('counts each client with a ticket waiting on us once', () => {
    const ids = clientsWaitingOnUs([t('c1'), t('c1'), t('c2')])
    expect([...ids].sort()).toEqual(['c1', 'c2'])
    expect(ids.size).toBe(2)
  })

  it('leaves out our reply last, a ticket we raised and the client has not answered, an unpaid bill and a closed ticket', () => {
    const ids = clientsWaitingOnUs([
      t('replied', { lastMessageDirection: 'outgoing' }),
      t('we-asked', { openedBy: 'outgoing', lastMessageDirection: 'outgoing' }),
      t('bill', { openedBy: 'outgoing', lastMessageDirection: 'incoming', bill: unpaid }),
      t('closed', { status: 'closed' }),
      t('waiting'),
    ])
    expect([...ids]).toEqual(['waiting'])
  })

  it('counts a client once its waiting ticket sits next to tickets that are not waiting', () => {
    expect(clientsWaitingOnUs([t('c1', { lastMessageDirection: 'outgoing' }), t('c1')]).size).toBe(1)
    expect(clientsWaitingOnUs([]).size).toBe(0)
  })
})
