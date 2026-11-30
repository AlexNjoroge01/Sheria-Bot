"use client"

import { toast } from "sonner"
import type { ReactNode } from "react"
import {
  RiArrowRightSLine,
  RiErrorWarningLine,
  RiFileCopyLine,
  RiRefreshLine,
  RiSparklingLine,
} from "@remixicon/react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { LiveThinking, AnswerTrace } from "@/components/thinking-trace"
import {
  categoryLabel,
  FOLLOW_UPS,
  formatAnswer,
  formatDuration,
  SECTION_LABELS,
  type Answer,
  type Exchange,
} from "@/components/chat-types"

const OUTCOME_LABEL: Record<string, string> = {
  ok: "Grounded in law",
  no_grounding: "No confident law match",
  clarification: "One detail needed",
  citation_failed: "Withheld — citation check failed",
  error: "Could not complete",
}

async function copyText(text: string, message: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(message)
  } catch {
    toast.error("Could not copy to the clipboard.")
  }
}

export function ChatExchange({
  exchange,
  isLast,
  busy,
  onRetry,
  onFollowUp,
}: {
  exchange: Exchange
  isLast: boolean
  busy: boolean
  onRetry: (exchange: Exchange) => void
  onFollowUp: (question: string) => void
}) {
  const outcome = exchange.outcome ?? (exchange.meta.grounded === false ? "no_grounding" : "ok")
  const suggestions = isLast && exchange.status === "complete" ? FOLLOW_UPS[exchange.meta.category ?? ""] ?? [] : []
  const sources = exchange.answer.sources ?? []
  const elapsed = formatDuration(exchange.elapsedMs)

  return (
    <article className="grid gap-3">
      {/* User message */}
      <div className="flex justify-end">
        <div className="max-w-[88%] md:max-w-[78%]">
          <div className="rounded-3xl rounded-br-lg bg-primary px-5 py-3.5 text-[15px] leading-relaxed text-primary-foreground shadow-[0_6px_24px_rgb(27_26_23/10%)]">
            {exchange.question}
          </div>
          <p className="mt-1.5 pr-2 text-right text-[10px] tracking-wide text-muted-foreground uppercase">
            {new Date(exchange.createdAt).toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </p>
        </div>
      </div>

      {/* Assistant message */}
      <div className="flex gap-3 md:gap-4">
        <span
          aria-hidden
          className="blob mt-1 hidden size-8 shrink-0 bg-accent/20 sm:block"
        />
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="font-heading text-lg leading-none">Sheria</span>
            {exchange.meta.category && (
              <span className="rounded-full bg-secondary/80 px-2.5 py-0.5 text-[10px] font-medium tracking-[0.12em] text-muted-foreground uppercase">
                {categoryLabel(exchange.meta.category)}
              </span>
            )}
            {exchange.status === "complete" && (
              <span
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-[10px] font-medium tracking-wide",
                  outcome === "ok"
                    ? "border-border bg-card text-muted-foreground"
                    : "border-dashed border-accent/40 bg-accent/5 text-accent",
                )}
              >
                {OUTCOME_LABEL[outcome] ?? OUTCOME_LABEL.ok}
              </span>
            )}
          </div>

          {exchange.status === "streaming" && <LiveThinking exchange={exchange} />}

          {exchange.status === "stopped" && (
            <Notice
              tone="neutral"
              title="You stopped this answer."
              body="No generated answer was shown. You can ask again whenever you are ready."
              action={
                <Button size="sm" variant="outline" className="rounded-full" onClick={() => onRetry(exchange)}>
                  <RiRefreshLine /> Try again
                </Button>
              }
            />
          )}

          {exchange.status === "error" && (
            <Notice
              tone="error"
              title="That answer could not be completed."
              body={
                exchange.error ??
                "The connection dropped or the service was temporarily unavailable. Nothing was invented."
              }
              action={
                <Button size="sm" variant="outline" className="rounded-full" onClick={() => onRetry(exchange)}>
                  <RiRefreshLine /> Try again
                </Button>
              }
            />
          )}

          {exchange.status === "complete" && exchange.answer.situation_summary === undefined && (
            <Notice
              tone="error"
              title="That answer could not be completed."
              body={
                exchange.error ??
                "No validated answer was returned. Nothing was invented."
              }
              action={
                <Button size="sm" variant="outline" className="rounded-full" onClick={() => onRetry(exchange)}>
                  <RiRefreshLine /> Try again
                </Button>
              }
            />
          )}

          {exchange.status === "complete" && exchange.answer.situation_summary !== undefined && (
            <div className="rounded-3xl border border-border/70 bg-card p-5 shadow-[0_10px_40px_rgb(27_26_23/5%)] md:p-7">
              <AnswerBody answer={exchange.answer} />

              <div className="mt-5 flex flex-wrap items-center gap-1 border-t border-border/60 pt-3">
                <button
                  type="button"
                  onClick={() => copyText(formatAnswer(exchange), "Answer copied")}
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                >
                  <RiFileCopyLine className="size-3.5" /> Copy
                </button>
                <button
                  type="button"
                  onClick={() => onRetry(exchange)}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-40"
                >
                  <RiRefreshLine className="size-3.5" /> Ask again
                </button>
                <span className="ml-auto pl-2 text-[11px] text-muted-foreground">
                  {exchange.cached && (
                    <span className="mr-1.5 inline-flex items-center gap-1 text-accent">
                      <RiSparklingLine className="size-3" /> Saved answer
                    </span>
                  )}
                  {elapsed ? `Answered in ${elapsed}` : null}
                  {elapsed && sources.length > 0 ? " · " : null}
                  {sources.length > 0
                    ? `${sources.length} source${sources.length === 1 ? "" : "s"}`
                    : null}
                </span>
              </div>

              <AnswerTrace exchange={exchange} />
            </div>
          )}
        </div>
      </div>

      {suggestions.length > 0 && (
        <div className="pl-0 sm:pl-12">
          <p className="eyebrow">Ask a follow-up</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                disabled={busy}
                onClick={() => onFollowUp(suggestion)}
                className="group inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:border-foreground/20 hover:bg-secondary hover:text-foreground disabled:opacity-50"
              >
                {suggestion}
                <RiArrowRightSLine className="size-3.5 -translate-x-0.5 opacity-0 transition-all group-hover:translate-x-0 group-hover:opacity-100" />
              </button>
            ))}
          </div>
        </div>
      )}
    </article>
  )
}

function Notice({
  tone,
  title,
  body,
  action,
}: {
  tone: "neutral" | "error"
  title: string
  body: string
  action?: ReactNode
}) {
  return (
    <div
      className={cn(
        "rounded-3xl border p-5",
        tone === "error"
          ? "border-accent/30 bg-accent/5"
          : "border-dashed border-border bg-background/50",
      )}
    >
      <div className="flex items-start gap-3">
        <span
          className={cn(
            "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full",
            tone === "error" ? "bg-accent/10 text-accent" : "bg-secondary text-muted-foreground",
          )}
        >
          <RiErrorWarningLine className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="font-heading text-lg leading-tight">{title}</p>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{body}</p>
          {action && <div className="mt-3">{action}</div>}
        </div>
      </div>
    </div>
  )
}

function AnswerBody({ answer }: { answer: Answer }) {
  const rights = answer.your_rights ?? []
  const powers = answer.what_they_can_legally_do ?? []
  const nextSteps = answer.what_you_can_do ?? []
  const sources = answer.sources ?? []

  return (
    <div className="grid gap-6">
      <Section index={0}>
        <p className="eyebrow">{SECTION_LABELS.situation_summary}</p>
        <p className="mt-1.5 text-[15px] leading-relaxed">{answer.situation_summary}</p>
      </Section>

      {rights.length > 0 && (
        <Section index={1}>
          <p className="eyebrow">{SECTION_LABELS.your_rights}</p>
          <ul className="mt-2 grid gap-3.5">
            {rights.map((item, index) => (
              <li key={index} className="grid gap-1.5">
                <span className="text-[15px] leading-relaxed">{item.right}</span>
                <Citation value={item.source} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {powers.length > 0 && (
        <Section index={2}>
          <p className="eyebrow">{SECTION_LABELS.what_they_can_legally_do}</p>
          <ul className="mt-2 grid gap-3.5">
            {powers.map((item, index) => (
              <li key={index} className="grid gap-1.5">
                <span className="text-[15px] leading-relaxed">{item.point}</span>
                <Citation value={item.source} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {nextSteps.length > 0 && (
        <Section index={3}>
          <p className="eyebrow">{SECTION_LABELS.what_you_can_do}</p>
          <ul className="mt-2 grid gap-1.5">
            {nextSteps.map((step, index) => (
              <li key={index} className="flex gap-2.5 text-[15px] leading-relaxed">
                <span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent/70" />
                {step}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {answer.if_things_go_wrong && (
        <Section index={4}>
          <div className="rounded-2xl bg-secondary/70 p-4">
            <p className="eyebrow">{SECTION_LABELS.if_things_go_wrong}</p>
            <p className="mt-1.5 text-sm leading-relaxed">{answer.if_things_go_wrong}</p>
          </div>
        </Section>
      )}

      {answer.confidence_note && (
        <Section index={5}>
          <div className="rounded-2xl border border-dashed border-border p-4 text-sm leading-relaxed text-muted-foreground">
            <span className="eyebrow mr-2 inline">{SECTION_LABELS.confidence_note}</span>
            {answer.confidence_note}
          </div>
        </Section>
      )}

      {sources.length > 0 && (
        <Section index={6}>
          <p className="eyebrow">{SECTION_LABELS.sources}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {sources.map((source, index) => (
              <button
                key={index}
                type="button"
                title="Copy citation"
                onClick={() => copyText(source, "Citation copied")}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-3 py-1 text-left text-xs text-foreground transition-colors hover:bg-secondary"
              >
                {source}
                <RiFileCopyLine className="size-3 text-muted-foreground" />
              </button>
            ))}
          </div>
        </Section>
      )}
    </div>
  )
}

function Section({ index, children }: { index: number; children: ReactNode }) {
  return (
    <div
      className="animate-in fade-in slide-in-from-bottom-1 duration-500 [animation-fill-mode:both] motion-reduce:animate-none"
      style={{ animationDelay: `${index * 70}ms` }}
    >
      {children}
    </div>
  )
}

function Citation({ value }: { value: string }) {
  return (
    <button
      type="button"
      onClick={() => copyText(value, "Citation copied")}
      title="Copy citation"
      className="w-fit rounded-full border border-border bg-card px-2.5 py-0.5 text-left text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
    >
      {value}
    </button>
  )
}
