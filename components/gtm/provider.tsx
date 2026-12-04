'use client'
// Shadow GTM client state: the data, board filters (kept in this browser), the lead drawer and dialogs, toasts,
// and saves. Saves show straight away and roll back if the server refuses them. With sample data, edits and new
// leads stay on this screen until the page reloads.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { applyUpdate, EMPTY_FILTERS, normaliseCrmData, todayIst, type BoardMode, type LeadFilters } from '@/lib/gtm/logic'
import type { CrmData, Lead, LeadUpdates } from '@/lib/gtm/types'

export type Toast = { id: number; text: string; tone: 'ok' | 'error' }

type SaveArgs = { lead: Lead; updates: LeadUpdates; etaIso?: string | null; note?: string; log?: string }
type CreateArgs = { firm: string; updates: LeadUpdates; etaIso?: string; note?: string; leadSource?: string }

type GtmState = {
  data: CrmData
  today: string
  userName: string
  canWrite: boolean
  savingRows: ReadonlySet<number>
  filters: LeadFilters
  setFilters: (f: Partial<LeadFilters>) => void
  resetFilters: () => void
  mode: BoardMode
  setMode: (m: BoardMode) => void
  lead: (row: number) => Lead | undefined
  drawerRow: number | null
  openLead: (row: number | null) => void
  editRow: number | null
  openEdit: (row: number | null) => void
  addOpen: boolean
  setAddOpen: (open: boolean) => void
  draftRow: number | null
  openDraft: (row: number | null) => void
  toasts: Toast[]
  toast: (text: string, tone?: Toast['tone']) => void
  save: (a: SaveArgs) => Promise<boolean>
  createLead: (a: CreateArgs) => Promise<boolean>
  refresh: (silent?: boolean) => Promise<void>
  refreshing: boolean
}

const Ctx = createContext<GtmState | null>(null)

export function useGtm(): GtmState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useGtm must be used inside GtmProvider')
  return v
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`)
  return json
}

const FILTER_KEY = 'shadowGtmFilters'
const MODE_KEY = 'shadowGtmMode'

export function GtmProvider({ initial, userName, children }: { initial: CrmData; userName: string; children: React.ReactNode }) {
  const [data, setData] = useState(initial)
  const [filters, setFiltersState] = useState<LeadFilters>(EMPTY_FILTERS)
  const [mode, setModeState] = useState<BoardMode>('stage')
  const [drawerRow, setDrawerRow] = useState<number | null>(null)
  const [editRow, setEditRow] = useState<number | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [draftRow, setDraftRow] = useState<number | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [savingRows, setSavingRows] = useState<ReadonlySet<number>>(new Set())
  const [refreshing, setRefreshing] = useState(false)
  const today = todayIst()
  const nextToast = useRef(1)

  // Owner, funnel and board mode are remembered in this browser (search and the other filters are not).
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(FILTER_KEY) || '{}') as Partial<LeadFilters>
      const m = localStorage.getItem(MODE_KEY)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from localStorage after hydration
      setFiltersState((f) => ({ ...f, owner: typeof saved.owner === 'string' ? saved.owner : '', funnel: saved.funnel === 'SMB' || saved.funnel === 'Enterprise' ? saved.funnel : '' }))
      if (m === 'bucket' || m === 'stage') setModeState(m)
    } catch {
      /* private mode or bad JSON: keep defaults */
    }
  }, [])

  const setFilters = useCallback((patch: Partial<LeadFilters>) => {
    setFiltersState((f) => {
      const next = { ...f, ...patch }
      try {
        localStorage.setItem(FILTER_KEY, JSON.stringify({ owner: next.owner, funnel: next.funnel }))
      } catch {
        /* ignore */
      }
      return next
    })
  }, [])
  const resetFilters = useCallback(() => setFilters({ ...EMPTY_FILTERS }), [setFilters])
  const setMode = useCallback((m: BoardMode) => {
    setModeState(m)
    try {
      localStorage.setItem(MODE_KEY, m)
    } catch {
      /* ignore */
    }
  }, [])

  const toast = useCallback((text: string, tone: Toast['tone'] = 'ok') => {
    const id = nextToast.current++
    setToasts((t) => [...t, { id, text, tone }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 6000 : 2500)
  }, [])

  const leadMap = useMemo(() => new Map(data.leads.map((l) => [l.row, l])), [data.leads])
  const lead = useCallback((row: number) => leadMap.get(row), [leadMap])

  const replaceLead = (row: number, next: Lead) => setData((d) => ({ ...d, leads: d.leads.map((l) => (l.row === row ? next : l)) }))
  // Rows with a save in flight. A ref so a second save on the same row is refused at once, not after a render.
  const inFlight = useRef(new Set<number>())
  const refreshRef = useRef<(silent?: boolean) => Promise<void>>(async () => {})
  const markSaving = (row: number, on: boolean) =>
    setSavingRows((s) => {
      const n = new Set(s)
      if (on) n.add(row)
      else n.delete(row)
      return n
    })

  const save = useCallback(
    async ({ lead: l, updates, etaIso, note = '', log = '' }: SaveArgs) => {
      if (!data.live && !data.sample) {
        toast('Editing is not available on this read-only copy.', 'error')
        return false
      }
      if (!Object.keys(updates).length && !note.trim()) {
        toast('No changes')
        return false
      }
      if (data.sample) {
        replaceLead(l.row, applyUpdate(l, updates, etaIso, [log, note.trim()].filter(Boolean).join('. '), today, userName))
        toast('Saved on this screen only. Sample data resets when the page reloads.')
        return true
      }
      if (inFlight.current.has(l.row)) {
        toast(`Still saving the last change to ${l.brand}. Try again in a moment.`, 'error')
        return false
      }
      const line = [log, note.trim()].filter(Boolean).join('. ')
      replaceLead(l.row, applyUpdate(l, updates, etaIso, line, today, userName))
      inFlight.current.add(l.row)
      markSaving(l.row, true)
      try {
        const r = await postJson<{ ok: boolean; row?: number }>('/api/gtm/update', { row: l.row, firm: l.brand, updates, note: note.trim(), log })
        if (r.row && r.row !== l.row) {
          const from = l.row
          const to = r.row
          setData((d) => ({ ...d, leads: d.leads.map((x) => (x.row === from ? { ...x, row: to } : x)) }))
          const remap = (v: number | null) => (v === from ? to : v)
          setDrawerRow(remap)
          setEditRow(remap)
          setDraftRow(remap)
        }
        toast('Saved')
        return true
      } catch (e) {
        replaceLead(l.row, l)
        toast(`Not saved, change undone: ${(e as Error).message}`, 'error')
        // The screen may be out of date; read it again so it shows what is really stored.
        void refreshRef.current(true)
        return false
      } finally {
        inFlight.current.delete(l.row)
        markSaving(l.row, false)
      }
    },
    [data.live, data.sample, today, userName, toast],
  )

  const refresh = useCallback(
    async (silent = false) => {
      if (data.sample) {
        if (!silent) toast('Sample data: there is nothing to refresh until real data is connected.')
        return
      }
      setRefreshing(true)
      try {
        const res = await fetch('/api/gtm/data', { cache: 'no-store' })
        const json = (await res.json().catch(() => ({}))) as CrmData & { error?: string }
        if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`)
        setData(json)
        if (!silent) toast('Refreshed')
      } catch (e) {
        if (!silent) toast(`Refresh failed: ${(e as Error).message}`, 'error')
      } finally {
        setRefreshing(false)
      }
    },
    [data.sample, toast],
  )
  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])

  const createLead = useCallback(
    async ({ firm, updates, etaIso, note = '', leadSource }: CreateArgs) => {
      if (data.sample) {
        const row = Math.max(1, ...data.leads.map((x) => x.row)) + 1
        const status = updates.Status || 'Yet to be connected'
        const base = normaliseCrmData({ leads: [{ row, brand: firm, status, owner: 'Gagan', leadSource }] }).leads[0]
        const created = applyUpdate(base, updates, etaIso, ['Created', note.trim()].filter(Boolean).join('. '), today, userName)
        setData((d) => ({ ...d, leads: [...d.leads, created] }))
        toast(`Added ${firm} on this screen only (sample data)`)
        return true
      }
      if (!data.live) {
        toast('Adding leads is not available on this read-only copy.', 'error')
        return false
      }
      try {
        const r = await postJson<{ ok: boolean; row?: number; created?: boolean }>('/api/gtm/update', {
          create: true,
          firm,
          updates,
          note,
          ...(leadSource ? { leadSource } : {}),
        })
        toast(r.created === false ? `Firm already existed, updated row ${r.row}` : `Created row ${r.row}`)
        await refresh(true)
        return true
      } catch (e) {
        toast(`Not created: ${(e as Error).message}`, 'error')
        return false
      }
    },
    [data.live, data.sample, data.leads, today, userName, refresh, toast],
  )

  const value: GtmState = {
    data,
    today,
    userName,
    canWrite: data.live || data.sample,
    savingRows,
    filters,
    setFilters,
    resetFilters,
    mode,
    setMode,
    lead,
    drawerRow,
    openLead: setDrawerRow,
    editRow,
    openEdit: setEditRow,
    addOpen,
    setAddOpen,
    draftRow,
    openDraft: setDraftRow,
    toasts,
    toast,
    save,
    createLead,
    refresh,
    refreshing,
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
