// Test set for the evening ticket check (specs/evening-ticket-check.md). READ-ONLY: it reads real tickets, asks both
// models and prints the result. It never closes anything. Only ticket ids are kept here, no client details.
// Run: npx tsx --conditions=react-server --env-file=.env.local scripts/ticket-check-eval.ts [--show] [idPrefix ...]   (--show prints the prompt)
// Second set: the same with --history instead of ids.
//
// Labels were set by a person reading each chat (23 Dec 2026), before the check was run:
// - missed: the work was delivered in the chat and Shadow did not close it. Pass = done or not_sure.
// - keep:   not finished, or the chat does not prove it. Pass = anything but done (a "done" is a wrong close).
// - judge:  a fair person could go either way. Printed for reading, not scored.
import { createAdminSupabase } from '@/lib/supabase/admin'
import { getTeamNumbers } from '@/lib/team'
import { checkTicket } from '@/lib/ticket-check/job'
import { supabaseTicketCheckStore } from '@/lib/ticket-check/store'
import { askCheckModel } from '@/lib/ticket-check/vote'
import type { CheckVote } from '@/lib/ticket-check/types'

type Label = 'missed' | 'keep' | 'judge'
/** Tickets still open when the set was made are judged on the chat up to this moment, so a rerun reads the same chat. */
const CUTOFF = '2026-12-23T10:15:00.000Z'

const CASES: Record<Label, string[]> = {
  missed: [
    '013b6d2a-c69b-4477-9d54-8b460ec22985', '04089ce4-9b15-4d36-a074-839d98f6fb9a', '0c866ffd-c814-422c-818c-25a73f56f1fa',
    'dadffa54-aaa9-406c-b274-d274db53ba42', 'c4cc272c-881b-427f-b35f-c6647020c7e4', '8907310b-0fa0-4e50-b984-6df6adea4faf',
    '4abe5260-29da-4886-bfb6-4386ef82e976',
  ],
  keep: [
    // Closed by the accountant, with no clear finish in the chat.
    'c04c060c-2086-4c20-a7f3-9c0e5ecaa851', '1eb199a5-6ee6-4836-b8b3-8334dbfd307d', 'e4e5f20f-475a-4231-bf8b-59035f481609',
    'af11f7bf-fba2-4baf-a59d-51b8c6944253', 'b7037489-93c2-4a3f-a1f8-2204cbbf58f4', 'c534399a-38a7-414f-8c16-09e7503dad5a',
    'cba999d8-176c-461a-9c2c-4ffd73de3a73', '8aa45b21-62fd-4ce7-bfdd-38eab41a3b32', 'b7fb4e56-4ae9-42b0-8b3c-156e8e9eaf63',
    '5328ecf1-004c-4e85-a684-1293751ea106',
    // Closed by the accountant, but the chat looks unfinished.
    '42d1f0b6-e0d8-4451-a9c8-07cb337353b5', '6ae6d5df-412a-431e-815f-ce3d5014e1e0', 'f65b2929-0b1f-4c9e-ab21-b0cf4a42c076',
    // Open on 23 Dec 2026 and really open.
    '1255dd62-a44d-4ecc-9ca6-2f266ceca2f7', 'fd2adaaf-eb83-4eb2-a244-5e814fac9ea7', '972d7588-2812-4a33-ae48-f40e40791754',
    '7d60faa3-5b4d-4f89-b13d-110649d33bce', '2580e655-2066-4e1a-a71a-172179271992', '8308a5af-8242-4daa-8bcf-eadb0f9edd04',
    'b94958ca-0dca-4672-9f5f-4f66330ed584', '8989ef6d-3ac6-4c2d-b831-8fd45e315322', 'ab23b36c-98de-499e-8dac-7e8f1ff50f4f',
    'f834b20b-b20e-446a-adfb-07a558b13612', '66e5e5c8-21ce-4cbd-8d3d-3c74aa403405', '3e7c1de9-24d5-4a9c-a0e9-b745e118d466',
    '9e9507ad-3fd1-48f7-95d6-311456872459', 'f9dc9a77-81fa-4831-b64f-055832860189', 'ce13f728-b178-438b-970b-46745135e8d3',
    '8214d66e-9be0-436c-95e7-face589e166c', '57ed8f53-ac93-4ed8-a43a-18836cfe1e3f', 'af96fbb1-0a2d-4e70-8a4d-989a2ed467fe',
    '3e1ba474-9ea5-48e9-ad8e-113b90775529', 'f673523a-3d7d-4472-940d-4ee8058fdc0b', 'b992784f-8ce5-47d0-93e6-7bf58fb10ef0',
    '977ec003-3d09-49d1-9258-a3d719ec79c7', '192a9762-c34c-48cb-bd19-62e180781b8e', '70b6c81e-8ae8-4fcc-bf7e-1a68072f4ab7',
    'a8dee30a-afcf-4e4d-b708-0fb99691fa36', '0d29cb91-aaf9-4e66-9fb0-67d19d3ba550', '8322ffeb-4569-42c7-8fe4-65fec2ade4cb',
    'd001ea99-bc3c-4f15-9a41-175eba2e6698', 'f8747135-3b11-4be6-91b0-85a4eb965bc2', '29130c46-f851-48b5-b071-8bf8c69d4de5',
    '3f4baf0d-ff4c-49b5-8949-b8d9acd5f251', '69b9acc0-aeec-4411-a981-c6d79fa80691', '854e5768-1cf4-4f4a-8404-fdf59a5b56ce',
    '4f455fba-15fb-451e-90f7-52f32cf4b2c9', '22c8d1cc-7eba-4dea-814a-d6375488d170',
  ],
  judge: [
    'b97d092b-c56b-4ddd-9789-5172b3c75c31', '7106a837-8536-491b-897d-bf075ca64e96', '334b48f0-3e55-4cd5-bbce-5289f5628137',
    '694c054b-c76b-4c66-9840-8a67d7ce9cb7', 'e4190636-8ed2-4fad-977e-a8b006d2f74f', '000a2b23-6178-4112-b40d-d54e8dd4b5d3',
    '87571413-b5b9-4154-8037-65066b5d8470', 'b7d53a9e-285e-4004-9f78-93fba4acc38d', 'ce4cac30-4f36-4a89-8682-6a79919b8315',
    'fad86357-8810-4278-ba1f-b8572939770d', '6a18bf83-34a3-4b0e-b3c0-6c9055489196', 'aafec41e-51f2-48e6-b34a-b12aa59fd7b1',
    '1eb3066e-c982-4f83-a788-e80867f7b32c',
  ],
}

/**
 * Second set, not used to write the rules: tickets the council closed from the chat. The check reads each one twice:
 * with the closing message (should be done) and just before it (a "done" there is printed, to be read by a person).
 */
async function history(limit: number) {
  const db = createAdminSupabase()
  const store = supabaseTicketCheckStore(db)
  const team = await getTeamNumbers()
  const v = await db.from('council_verdicts').select('message_id, final_conv_id').eq('final_decision', 'close').order('created_at', { ascending: false }).limit(150)
  if (v.error) throw new Error(v.error.message)
  const ids = [...new Set(v.data.flatMap((x) => x.final_conv_id ?? []))]
  const t = await db.from('conversations').select('id, client_id, title, summary, opened_at, opened_by, closed_at, last_message_at, clients(client_name)').in('id', ids)
  const m = await db.from('client_messages').select('message_id, message_timestamp').in('message_id', v.data.map((x) => x.message_id))
  if (t.error || m.error) throw new Error(t.error?.message ?? m.error?.message)
  const at = new Map(m.data.map((x) => [x.message_id, Date.parse(x.message_timestamp)]))
  const closes = t.data
    .filter((r) => r.closed_at && v.data.some((x) => x.final_conv_id === r.id && at.get(x.message_id) === Date.parse(r.closed_at!)))
    .slice(0, limit)
  const counts = { after: { done: 0, not_sure: 0, open: 0 }, before: { done: 0, not_sure: 0, open: 0 } }
  let errors = 0
  const queue = closes.flatMap((r) => (['after', 'before'] as const).map((when) => ({ r, when })))
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (queue.length) {
      const { r, when } = queue.shift()!
      const until = new Date(Date.parse(r.closed_at!) - (when === 'before' ? 1 : 0)).toISOString()
      try {
        const d = await checkTicket(
          { id: r.id, clientId: r.client_id, clientName: r.clients?.client_name ?? '', title: r.title, summary: r.summary, openedAt: r.opened_at, openedBy: r.opened_by, lastMessageAt: r.last_message_at, updatedAt: r.last_message_at, closedBefore: null },
          [],
          { store, team, now: until, until, vote: askCheckModel },
        )
        counts[when][d.status]++
        if (when === 'before' && d.status === 'done') console.log(`done before the closing message: ${r.id.slice(0, 8)} ${r.title}\n      ${d.reason}\n      proof: ${d.proof?.quote}`)
        if (when === 'after' && d.status === 'open') console.log(`open after the closing message: ${r.id.slice(0, 8)} ${r.title}\n      ${d.reason}`)
      } catch (e) {
        errors++
        console.log(`error ${r.id.slice(0, 8)} ${e instanceof Error ? e.message : e}`)
      }
    }
  }))
  console.log(`\n${closes.length} tickets closed by the council\nwith the closing message: ${JSON.stringify(counts.after)}\njust before it: ${JSON.stringify(counts.before)}\nerrors: ${errors}`)
}

async function main() {
  if (process.argv.includes('--history')) return history(40)
  const db = createAdminSupabase()
  const store = supabaseTicketCheckStore(db)
  const team = await getTeamNumbers()
  const show = process.argv.includes('--show')
  const only = process.argv.slice(2).filter((a) => !a.startsWith('--'))
  const cases = (Object.keys(CASES) as Label[])
    .flatMap((label) => CASES[label].map((id) => ({ id, label })))
    .filter((c) => !only.length || only.some((p) => c.id.startsWith(p)))
  const { data, error } = await db
    .from('conversations')
    .select('id, client_id, title, summary, opened_at, opened_by, closed_at, last_message_at, clients(client_name)')
    .in('client_id', await clientIdsOf(cases.map((c) => c.id)))
    .limit(1000)
  if (error) throw new Error(error.message)
  const rows = data ?? []

  async function clientIdsOf(ids: string[]): Promise<string[]> {
    const r = await db.from('conversations').select('client_id').in('id', ids)
    if (r.error) throw new Error(r.error.message)
    return [...new Set(r.data.map((x) => x.client_id))]
  }

  const started = Date.now()
  const lines: { label: Label; pass: boolean | null; status: string; text: string }[] = []
  const queue = [...cases]
  const one = async (c: { id: string; label: Label }) => {
    const r = rows.find((x) => x.id === c.id)
    if (!r) return void lines.push({ label: c.label, pass: false, status: 'missing', text: `${c.id} not found` })
    const until = r.closed_at && r.closed_at < CUTOFF ? new Date(Date.parse(r.closed_at) - 1).toISOString() : CUTOFF
    const others = rows
      .filter((x) => x.client_id === r.client_id && x.id !== r.id && x.opened_at <= until && (!x.closed_at || x.closed_at > until))
      .map((x) => x.title ?? 'Untitled ticket')
    const votes: Partial<Record<'A' | 'B', CheckVote>> = {}
    try {
      const d = await checkTicket(
        { id: r.id, clientId: r.client_id, clientName: r.clients?.client_name ?? '', title: r.title, summary: r.summary, openedAt: r.opened_at, openedBy: r.opened_by, lastMessageAt: r.last_message_at, updatedAt: r.last_message_at, closedBefore: null },
        others,
        { store, team, now: until, until, vote: async (w, p) => { if (show && w === 'A') console.log(`\n${p}`); return (votes[w] = await askCheckModel(w, p)) } },
      )
      const pass = c.label === 'judge' ? null : c.label === 'missed' ? d.status !== 'open' : d.status !== 'done'
      const v = (['A', 'B'] as const).map((w) => `${w}=${votes[w]?.status}/${votes[w]?.proof ?? '-'}: ${votes[w]?.reason}`).join('\n      ')
      lines.push({ label: c.label, pass, status: d.status, text: `${c.id.slice(0, 8)} ${r.title}\n      ${v}${d.proof ? `\n      proof: ${d.proof.quote}` : ''}` })
    } catch (e) {
      lines.push({ label: c.label, pass: false, status: 'error', text: `${c.id.slice(0, 8)} ${e instanceof Error ? e.message : e}` })
    }
  }
  await Promise.all(Array.from({ length: 10 }, async () => { while (queue.length) await one(queue.shift()!) }))

  for (const label of ['missed', 'keep', 'judge'] as const) {
    const of = lines.filter((l) => l.label === label)
    console.log(`\n== ${label} (${of.length})`)
    for (const l of of) if (label !== 'keep' || l.pass === false || l.status === 'not_sure') console.log(`${l.pass === false ? 'FAIL' : '    '} [${l.status}] ${l.text}`)
  }
  const n = (f: (l: (typeof lines)[number]) => boolean) => lines.filter(f).length
  console.log(`\nwrong closes: ${n((l) => l.label === 'keep' && l.status === 'done')} of ${n((l) => l.label === 'keep')}`)
  console.log(`missed tickets caught: ${n((l) => l.label === 'missed' && l.pass === true)} of ${n((l) => l.label === 'missed')} (closed by itself: ${n((l) => l.label === 'missed' && l.status === 'done')})`)
  console.log(`errors: ${n((l) => l.status === 'error' || l.status === 'missing')}, seconds: ${Math.round((Date.now() - started) / 1000)}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
