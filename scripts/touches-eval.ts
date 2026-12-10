/*
 * Touches classifier evaluation. READ ONLY: no database, no WhatsApp, no Teams. Only model calls (OPENROUTER_MODEL_A).
 * Spec: specs/touches-v1.md (Classification). Target before switching touches on: no "No" case gets a touch, and at
 * least 90% agreement on the rest.
 *
 * Run by a human, from the repo root, with a case file from the team-approved review sheet (keep it in exports/,
 * never commit it):
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/touches-eval.ts exports/touch-cases.json
 *
 * Case file: a JSON array of
 *   { "text": string, "messageType": string | null, "expectTouch": boolean, "expectLabel"?: TouchLabel, "before"?: string[] }
 * "before" (optional) is up to 2 earlier messages in the group, oldest first, for context.
 * --conditions=react-server lets the server-only modules load outside Next.
 * Message text is never printed in full: at most the first 60 characters, after masking.
 */
import { readFileSync } from 'node:fs'
import { maskCredentials } from '@/lib/ai/redact'
import { ruleLabel } from '@/lib/touches/classify-rules'
import { BATCH_SIZE, classifyMessages, CONTEXT_MESSAGES, MAX_BATCHES, type ClassifyItem } from '@/lib/touches/classify'
import { QUALIFYING_LABELS, TOUCH_LABELS, type TouchLabel } from '@/lib/touches/types'

type Case = { text: string; messageType: string | null; expectTouch: boolean; expectLabel?: TouchLabel; before?: string[] }

const PREVIEW_CHARS = 60

function preview(text: string): string {
  const one = maskCredentials(text).replace(/\s+/g, ' ').trim()
  return one.length > PREVIEW_CHARS ? `${one.slice(0, PREVIEW_CHARS)}...` : one
}

function pct(n: number, d: number): string {
  return d ? `${((100 * n) / d).toFixed(1)}% (${n}/${d})` : 'n/a'
}

function isLabel(v: unknown): v is TouchLabel {
  return typeof v === 'string' && (TOUCH_LABELS as readonly string[]).includes(v)
}

function readCases(path: string): Case[] {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!Array.isArray(raw)) throw new Error('The case file must be a JSON array.')
  return raw.map((c, i) => {
    const r = c as Record<string, unknown>
    if (typeof r.text !== 'string' || typeof r.expectTouch !== 'boolean') {
      throw new Error(`Case ${i + 1}: "text" (string) and "expectTouch" (boolean) are required.`)
    }
    if (r.expectLabel !== undefined && !isLabel(r.expectLabel)) throw new Error(`Case ${i + 1}: unknown expectLabel.`)
    return {
      text: r.text,
      messageType: typeof r.messageType === 'string' ? r.messageType : null,
      expectTouch: r.expectTouch,
      expectLabel: r.expectLabel as TouchLabel | undefined,
      before: Array.isArray(r.before) ? r.before.filter((b): b is string => typeof b === 'string').slice(-CONTEXT_MESSAGES) : [],
    }
  })
}

async function main(): Promise<void> {
  const path = process.argv.slice(2).find((a) => !a.startsWith('--'))
  if (!path) {
    console.error('Usage: npx tsx --conditions=react-server --env-file=.env.local scripts/touches-eval.ts <cases.json>')
    process.exit(1)
  }
  const cases = readCases(path)
  const items: ClassifyItem[] = cases.map((c, i) => ({ id: `case-${i + 1}`, body: c.text, messageType: c.messageType, before: c.before ?? [] }))
  console.log(`Loaded ${cases.length} cases. Classifying (rules first, then the model)...`)
  // classifyMessages sends at most MAX_BATCHES batches per call (the job's time limit), so feed it in chunks.
  const labels = new Map<string, TouchLabel>()
  const chunk = BATCH_SIZE * MAX_BATCHES
  for (let i = 0; i < items.length; i += chunk) {
    for (const [id, label] of await classifyMessages(items.slice(i, i + chunk))) labels.set(id, label)
    process.stdout.write('.')
  }

  const qualifying = new Set<TouchLabel>(QUALIFYING_LABELS)
  let touchChecked = 0
  let touchAgree = 0
  let labelChecked = 0
  let labelAgree = 0
  let byRule = 0
  const unlabelled: number[] = []
  const falseTouches: string[] = []
  const missedTouches: string[] = []
  const labelMisses: string[] = []

  cases.forEach((c, i) => {
    const id = `case-${i + 1}`
    const label = labels.get(id)
    const rule = ruleLabel(c.text, c.messageType)
    if (rule) byRule++
    if (!label) {
      unlabelled.push(i + 1)
      return
    }
    const source = rule ? 'rule' : 'model'
    const touch = qualifying.has(label)
    touchChecked++
    if (touch === c.expectTouch) touchAgree++
    else if (touch) falseTouches.push(`  #${i + 1} [${label}, ${source}] ${preview(c.text)}`)
    else missedTouches.push(`  #${i + 1} [${label}, ${source}] ${preview(c.text)}`)
    if (c.expectLabel) {
      labelChecked++
      if (label === c.expectLabel) labelAgree++
      else labelMisses.push(`  #${i + 1} expected ${c.expectLabel}, got ${label} (${source}): ${preview(c.text)}`)
    }
  })

  console.log(`\nLabelled by rules: ${byRule} of ${cases.length}. Unlabelled (model failed): ${unlabelled.length}${unlabelled.length ? ` (#${unlabelled.join(', #')})` : ''}`)
  console.log(`Agreement on expectTouch: ${pct(touchAgree, touchChecked)}`)
  console.log(`Agreement on expectLabel: ${pct(labelAgree, labelChecked)}`)

  console.log(`\nTouch would be sent but expectTouch is false (${falseTouches.length}). Target: 0.`)
  console.log(falseTouches.length ? falseTouches.join('\n') : '  (none)')
  console.log(`\nNo touch but expectTouch is true (${missedTouches.length}):`)
  console.log(missedTouches.length ? missedTouches.join('\n') : '  (none)')
  if (labelMisses.length) console.log(`\nLabel differences (${labelMisses.length}):\n${labelMisses.join('\n')}`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
