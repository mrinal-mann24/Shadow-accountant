/*
 * Closing follow-ups evaluation (specs/followups-closing.md) on the labelled set in lib/followups/closing-cases.ts.
 * NEVER touches the database: no Supabase client is created. Only model calls (OpenRouter), one per model step.
 *
 * Run by a human, from the repo root (needs OPENROUTER_API_KEY and OPENROUTER_MODEL_A, or _B with --slot B):
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/followups-closing-eval.ts
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/followups-closing-eval.ts --only closing --slot B
 *
 * --only closing|notes   closing: client confirmations, files and team messages (delivery model, as the job runs it);
 *                        notes: team extraction of pasted meeting notes (document requests only)
 * --slot A|B             model slot (default A, the one the job uses)
 * --conditions=react-server lets the server-only modules load outside Next.
 *
 * Prints per-case PASS / FAIL, then closes right, false closes (an item closed that is still open: the costly error)
 * and missed closes. Routing that needs no model (rule, none) is checked in lib/followups/closing-eval.test.ts.
 */
import { getModel, getModelId, type ModelSlot } from '@/lib/ai/openrouter'
import { CLOSING_CASES, NOTES_TEAM_CASES, notesDocsMatch, simulateClose } from '@/lib/followups/closing-cases'
import { createFollowUpAI } from '@/lib/followups/extract'
import { looksLikeMeetingNotes } from '@/lib/followups/prefilter'

function arg(name: string): string | null {
  const args = process.argv.slice(2)
  const i = args.indexOf(name)
  return i >= 0 ? (args[i + 1] ?? null) : null
}

async function main(): Promise<void> {
  const only = arg('--only')
  if (only && only !== 'closing' && only !== 'notes') throw new Error('--only must be closing or notes')
  const slot: ModelSlot = arg('--slot') === 'B' ? 'B' : 'A'
  const ai = createFollowUpAI({ model: getModel(slot) })
  console.log(`Follow-ups closing eval: model ${getModelId(slot)} (slot ${slot})\n`)
  const started = Date.now()
  let passed = 0
  let failed = 0
  let errors = 0

  if (only !== 'notes') {
    const t = { right: 0, falseCloses: 0, missed: 0, expected: 0 }
    const byGroup = { already_done: { pass: 0, n: 0 }, still_open: { pass: 0, n: 0 } }
    for (const c of CLOSING_CASES) {
      try {
        const run = await simulateClose(c, ai)
        const want = new Set(c.closes)
        const got = new Set(run.closed)
        const falseCloses = [...got].filter((id) => !want.has(id))
        const missed = [...want].filter((id) => !got.has(id))
        t.right += [...got].filter((id) => want.has(id)).length
        t.falseCloses += falseCloses.length
        t.missed += missed.length
        t.expected += want.size
        const ok = !falseCloses.length && !missed.length
        byGroup[c.group].n++
        if (ok) byGroup[c.group].pass++
        if (ok) passed++
        else failed++
        const why = [
          ...(falseCloses.length ? [`FALSE CLOSE ${falseCloses.join(', ')}`] : []),
          ...(missed.length ? [`missed ${missed.join(', ')}`] : []),
        ]
        console.log(`${ok ? 'PASS ' : 'FAIL '} ${c.id} [${run.path}${run.ruleIds.length ? ', rule' : ''}, ${run.calls.length} model call(s)]${why.length ? `\n        ${why.join('; ')}` : ''}`)
      } catch (e) {
        errors++
        console.log(`ERROR ${c.id}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    console.log(`\nClosing: already done ${byGroup.already_done.pass}/${byGroup.already_done.n} right, still open ${byGroup.still_open.pass}/${byGroup.still_open.n} right`)
    console.log(`Closes right ${t.right}/${t.expected}, false closes ${t.falseCloses}, missed closes ${t.missed}\n`)
  }

  if (only !== 'closing') {
    for (const c of NOTES_TEAM_CASES) {
      try {
        const msg = {
          message_id: `m-${c.id}`,
          client_id: 'eval-client',
          conversation_id: null,
          body: c.body,
          direction: 'outgoing' as const,
          sender_name: 'Priya (team)',
          message_timestamp: '2026-12-03T06:30:00Z',
        }
        const notes = looksLikeMeetingNotes(c.body)
        const out = await ai.team(msg, [], '2026-12-03', notes ? { meetingNotes: true } : undefined)
        const { ok, got } = notesDocsMatch(out, c.documents)
        if (ok) passed++
        else failed++
        console.log(`${ok ? 'PASS ' : 'FAIL '} ${c.id} [notes ${notes}] documents: ${got.length ? got.join(' | ') : '(none)'}`)
      } catch (e) {
        errors++
        console.log(`ERROR ${c.id}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }

  console.log(`\n${passed} passed, ${failed} failed, ${errors} errors in ${((Date.now() - started) / 1000).toFixed(0)} s`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
