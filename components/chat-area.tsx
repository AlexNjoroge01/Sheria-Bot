"use client"

import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"

const QUICK_SCENARIOS: { label: string; question: string; category: string }[] = [
  { label: "Traffic stop", question: "The police stopped my car — what can they legally ask for, and what are my rights?", category: "traffic_stop" },
  { label: "Arrest", question: "I have just been arrested. What are my rights at the police station?", category: "arrest" },
  { label: "Search", question: "Can the police search me or my house without a warrant?", category: "search" },
  { label: "Protest", question: "I want to join a peaceful demonstration — are my rights protected, and what can police do?", category: "protest" },
  { label: "Detention", question: "How long can the police keep me in custody without taking me to court?", category: "detention" },
]

type RightItem = { right: string; source: string }
type PowerItem = { point: string; source: string }
export type Answer = {
  situation_summary?: string
  your_rights?: RightItem[]
  what_they_can_legally_do?: PowerItem[]
  what_you_can_do?: string[]
  if_things_go_wrong?: string
  sources?: string[]
  confidence_note?: string
}

type Exchange = {
  id: number
  question: string
  meta: { category?: string; grounded?: boolean }
  answer: Answer
  ready: boolean
}

const SECTION_LABELS: Record<string, string> = {
  situation_summary: "Your situation",
  your_rights: "Your rights",
  what_they_can_legally_do: "What the police can legally do",
  what_you_can_do: "What you can do",
  if_things_go_wrong: "If things go wrong",
  sources: "Sources",
  confidence_note: "Confidence note",
}

export function ChatArea({ user }: { user: { email: string; role: "user" | "admin" } }) {
  const [exchanges, setExchanges] = useState<Exchange[]>([])
  const [question, setQuestion] = useState("")
  const [busy, setBusy] = useState(false)

  async function ask(rawQuestion: string) {
    const text = rawQuestion.trim()
    if (!text || busy) return
    const history = exchanges
      .filter((exchange) => exchange.ready && exchange.answer.situation_summary)
      .slice(-3)
      .map((exchange) => ({
        question: exchange.question.slice(0, 500),
        situation_summary: (exchange.answer.situation_summary ?? "").slice(0, 500),
      }))
    setQuestion("")
    setBusy(true)
    const id = Date.now()
    setExchanges((prev) => [
      ...prev,
      { id, question: text, meta: {}, answer: {}, ready: false },
    ])

    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: text, history }),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        toast.error(data.error ?? `Request failed (${res.status})`)
        setExchanges((prev) => prev.filter((e) => e.id !== id))
        setBusy(false)
        return
      }

      // NDJSON event stream: {"type":"section|meta|done", ...}
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      let closed = false

      const apply = (event: Record<string, unknown>) => {
        setExchanges((prev) =>
          prev.map((e) => {
            if (e.id !== id) return e
            const exchange = { ...e, answer: { ...e.answer } }
            if (event.type === "meta") {
              exchange.meta = { category: event.category as string, grounded: event.grounded as boolean }
            } else if (event.type === "section") {
              exchange.answer = { ...exchange.answer, [event.key as string]: event.value }
            } else if (event.type === "done") {
              exchange.ready = true
              if (!event.grounded) {
                toast.message("Answered without a confident law match", {
                  description: "We refused to guess — the corpus doesn't cover this clearly yet.",
                })
              }
            }
            return exchange
          }),
        )
        if (event.type === "done") closed = true
      }

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newlineIndex: number
        while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newlineIndex).trim()
          buffer = buffer.slice(newlineIndex + 1)
          if (line) {
            try {
              apply(JSON.parse(line))
            } catch {
              // ignore a malformed partial line
            }
          }
        }
      }
      if (!closed) {
        // Stream ended without a done event — treat partial as final.
        setExchanges((prev) => prev.map((e) => (e.id === id ? { ...e, ready: true } : e)))
      }
    } catch {
      toast.error("Network error while getting your answer.")
      setExchanges((prev) =>
        prev.map((e) => {
          if (e.id !== id) return e
          return {
            ...e,
            ready: true,
            answer: {
              ...e.answer,
              situation_summary: "The connection dropped before an answer could be produced.",
            },
          }
        }),
      )
    }
    setBusy(false)
  }

  const firstExchange = exchanges.length === 0

  return (
    <div className="mx-auto w-full max-w-3xl px-5 pb-16">
      {exchanges.length > 0 && (
        <div className="flex justify-end pt-6">
          <Button
            variant="ghost"
            size="sm"
            className="rounded-full text-muted-foreground hover:text-foreground"
            onClick={() => {
              setExchanges([])
              setQuestion("")
            }}
          >
            New conversation
          </Button>
        </div>
      )}
      {firstExchange && (
        <div className="pt-14 pb-10 text-center md:pt-20">
          <p className="eyebrow">Sheria — Grounded in Kenyan law</p>
          <h1 className="mt-4 font-heading text-4xl font-normal md:text-5xl">
            Hello {user.email.split("@")[0]}. What is the situation?
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-muted-foreground">
            Describe it plainly — a sheng–English mix is fine. Sheria will answer
            from the law, and show you the exact article or section it used.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            {QUICK_SCENARIOS.map((scenario) => (
              <button
                key={scenario.label}
                onClick={() => ask(scenario.question)}
                disabled={busy}
                className="rounded-full border border-border bg-card px-4 py-2 text-sm text-foreground transition-colors hover:bg-secondary disabled:opacity-50"
              >
                {scenario.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-8 py-6">
        {exchanges.map((exchange) => (
          <Card key={exchange.id} className="overflow-hidden rounded-3xl">
            <CardContent className="p-6 md:p-8">
              <p className="text-xs tracking-wide text-muted-foreground uppercase">
                {exchange.meta.category?.replaceAll("_", " ")} · your question
              </p>
              <p className="mt-1 font-heading text-xl leading-snug font-medium">
                {exchange.question}
              </p>

              {exchange.answer.situation_summary === undefined ? (
                <div className="mt-6 grid gap-4">
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="h-24 w-full rounded-2xl" />
                  <Skeleton className="h-24 w-full rounded-2xl" />
                  <Skeleton className="h-14 w-1/2 rounded-2xl" />
                </div>
              ) : (
                <AnswerBody answer={exchange.answer} grounded={exchange.meta.grounded} />
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {/* composer */}
      <div className="sticky bottom-6">
        <Card className="rounded-2xl p-2 shadow-[0_16px_60px_rgb(27_26_23/10%)]">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              ask(question)
            }}
          >
            <Input
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="e.g. trafic stop: can the officer search my car without a warrant?"
              disabled={busy}
              className="h-12 border-0 bg-transparent shadow-none focus-visible:ring-0"
              maxLength={1000}
            />
            <Button type="submit" disabled={busy || !question.trim()} className="h-11 rounded-full bg-primary px-5">
              {busy ? "…" : "Ask"}
            </Button>
          </form>
        </Card>
      </div>
    </div>
  )
}

function AnswerBody({ answer, grounded }: { answer: Answer; grounded?: boolean }) {
  const rights = answer.your_rights ?? []
  const powers = answer.what_they_can_legally_do ?? []
  const nextSteps = answer.what_you_can_do ?? []
  const sources = answer.sources ?? []

  return (
    <div className="mt-6 grid gap-6">
      <div>
        <p className="eyebrow">{SECTION_LABELS.situation_summary}</p>
        <p className="mt-1.5 leading-relaxed">{answer.situation_summary}</p>
      </div>

      {rights.length > 0 && (
        <div>
          <p className="eyebrow">{SECTION_LABELS.your_rights}</p>
          <ul className="mt-2 grid gap-3">
            {rights.map((item, index) => (
              <li key={index} className="flex flex-col gap-1.5">
                <span className="leading-relaxed">{item.right}</span>
                <Badge variant="outline" className="w-fit">{item.source}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}

      {powers.length > 0 && (
        <div>
          <p className="eyebrow">{SECTION_LABELS.what_they_can_legally_do}</p>
          <ul className="mt-2 grid gap-3">
            {powers.map((item, index) => (
              <li key={index} className="flex flex-col gap-1.5">
                <span className="leading-relaxed">{item.point}</span>
                <Badge variant="outline" className="w-fit">{item.source}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}

      {answer.what_you_can_do && nextSteps.length > 0 && (
        <div>
          <p className="eyebrow">{SECTION_LABELS.what_you_can_do}</p>
          <ul className="mt-2 list-disc space-y-1.5 pl-5">
            {nextSteps.map((step, index) => (
              <li key={index} className="leading-relaxed">{step}</li>
            ))}
          </ul>
        </div>
      )}

      {answer.if_things_go_wrong && (
        <div className="rounded-2xl bg-secondary/70 p-4">
          <p className="eyebrow">{SECTION_LABELS.if_things_go_wrong}</p>
          <p className="mt-1.5 text-sm leading-relaxed">{answer.if_things_go_wrong}</p>
        </div>
      )}

      {answer.confidence_note && (
        <div className="rounded-2xl border border-dashed border-border p-4 text-sm leading-relaxed text-muted-foreground">
          <span className="eyebrow mr-2 inline">{SECTION_LABELS.confidence_note}</span>
          {answer.confidence_note}
        </div>
      )}

      {sources.length > 0 && (
        <div>
          <p className="eyebrow">{SECTION_LABELS.sources}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {sources.map((source, index) => (
              <Badge key={index} variant="default">{source}</Badge>
            ))}
          </div>
        </div>
      )}

      {grounded === false && (
        <Badge variant="accent" className="w-fit">Answered without a law-grounded match</Badge>
      )}
    </div>
  )
}
