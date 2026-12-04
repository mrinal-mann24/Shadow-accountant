'use client'
// Shadow GTM Chat: questions about the restaurant pipeline, answered from the GTM data only. Works once real data is connected.
import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { GtmTitle } from './ui'

type Msg = { role: 'user' | 'assistant'; content: string; error?: boolean }

const SUGGESTIONS = ['Which leads are overdue?', "What's pending with me this week?", 'How much do we owe Raghvendra?', 'Which Hot leads have no next step?']
const MAX_HISTORY = 40

export function ChatView() {
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [msgs, busy])

  async function ask(text: string) {
    const content = text.trim()
    if (!content || busy) return
    setQ('')
    const history: Msg[] = [...msgs.filter((m) => !m.error), { role: 'user', content }]
    setMsgs((m) => [...m, { role: 'user', content }])
    setBusy(true)
    try {
      const res = await fetch('/api/gtm/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: history.slice(-MAX_HISTORY).map(({ role, content: c }) => ({ role, content: c.slice(0, 4000) })) }),
      })
      const json = (await res.json().catch(() => ({}))) as { text?: string; error?: string }
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`)
      setMsgs((m) => [...m, { role: 'assistant', content: json.text || 'No answer came back.' }])
    } catch (e) {
      setMsgs((m) => [...m, { role: 'assistant', content: `Could not answer: ${(e as Error).message}`, error: true }])
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <GtmTitle title="Chat" description="Ask about the restaurant pipeline. Answers use only the CRM data, so check anything important on the lead itself." />
      <section className="anim-rise flex h-[calc(100svh-300px)] min-h-[420px] flex-col rounded-2xl border bg-card">
        <div className="flex-1 overflow-y-auto px-5 py-5">
          {msgs.length === 0 ? (
            <div className="mx-auto flex max-w-lg flex-col items-center gap-4 pt-8 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-primary-soft text-accent-foreground">
                <Sparkles className="size-5" aria-hidden />
              </span>
              <p className="text-sm text-muted-foreground">Try one of these, or type your own question.</p>
              <div className="flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" onClick={() => ask(s)} className="rounded-full border px-3 py-1.5 text-[13px] transition-colors hover:border-primary/40 hover:bg-primary-soft">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3" aria-live="polite">
              {msgs.map((m, i) => (
                <div
                  key={i}
                  className={cn(
                    'max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap',
                    m.role === 'user' ? 'self-end bg-primary text-primary-foreground' : m.error ? 'self-start bg-destructive-soft text-destructive' : 'self-start bg-secondary',
                  )}
                >
                  {m.content}
                </div>
              ))}
              {busy && <div className="self-start rounded-2xl bg-secondary px-3.5 py-2.5 text-sm text-muted-foreground">Thinking...</div>}
              <div ref={end} />
            </div>
          )}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void ask(q)
          }}
          className="flex items-end gap-2 border-t p-3"
        >
          <Textarea
            aria-label="Ask about the funnel"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void ask(q)
              }
            }}
            rows={1}
            maxLength={4000}
            placeholder="Ask about the funnel"
            className="max-h-32 min-h-9 resize-none"
          />
          <Button type="submit" size="icon" disabled={busy || !q.trim()} aria-label="Send">
            <ArrowUp aria-hidden />
          </Button>
        </form>
      </section>
    </div>
  )
}
