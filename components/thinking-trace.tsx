"use client"

import { useEffect, useState, type ComponentType } from "react"
import {
  RiBookOpenLine,
  RiChat3Line,
  RiCheckLine,
  RiFlashlightLine,
  RiLoader4Line,
  RiQuillPenLine,
  RiSearchLine,
  RiShieldCheckLine,
} from "@remixicon/react"
import type { AskStage } from "@/lib/ask-pipeline"
import { cn } from "@/lib/utils"
import { formatDuration, type Exchange, type StageTraceEntry } from "@/components/chat-types"

const STAGE_META: Record<
  AskStage,
  { label: string; icon: ComponentType<{ className?: string }>; hint: string }
> = {
  cache: {
    label: "Checking for a saved answer",
    icon: RiFlashlightLine,
    hint: "Looking for an identical question answered recently.",
  },
  understand: {
    label: "Understanding your question",
    icon: RiChat3Line,
    hint: "Reading the question and identifying the area of law.",
  },
  search: {
    label: "Searching Kenyan law",
    icon: RiSearchLine,
    hint: "Matching your situation against the Constitution, statutes and cited provisions.",
  },
  ground: {
    label: "Reading the closest provisions",
    icon: RiBookOpenLine,
    hint: "A confidence floor decides whether there is enough law to answer safely.",
  },
  write: {
    label: "Writing your answer",
    icon: RiQuillPenLine,
    hint: "Drafting a structured answer from the provisions that matched.",
  },
  verify: {
    label: "Checking every citation",
    icon: RiShieldCheckLine,
    hint: "Confirming each cited article or section was actually retrieved.",
  },
}

type StageRow = {
  stage: AskStage
  done: boolean
  detail?: string
  durationMs?: number
}

function toRows(trace: StageTraceEntry[]): StageRow[] {
  const order: AskStage[] = []
  for (const entry of trace) {
    if (!order.includes(entry.stage)) order.push(entry.stage)
  }
  return order.map((stage) => {
    const entries = trace.filter((entry) => entry.stage === stage)
    const last = entries[entries.length - 1]
    return {
      stage,
      done: last.status === "done",
      detail: last.detail,
      durationMs: last.status === "done" ? last.at - entries[0].at : undefined,
    }
  })
}

function ElapsedTime({ start, active }: { start: number; active: boolean }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(id)
  }, [active])

  const seconds = Math.max(0, (now - start) / 1000)
  return <span className="tabular-nums">{seconds.toFixed(1)}s</span>
}

function StageRows({
  rows,
  running,
  startedAt,
}: {
  rows: StageRow[]
  running: boolean
  startedAt: number
}) {
  return (
    <ol className="grid gap-3">
      {rows.map((row, index) => {
        const meta = STAGE_META[row.stage]
        const Icon = meta.icon
        const active = running && !row.done && index === rows.length - 1
        const pending = !row.done && !active
        return (
          <li key={row.stage} className="flex gap-3">
            <span
              className={cn(
                "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border",
                row.done && "border-transparent bg-secondary text-foreground",
                active && "border-accent/30 bg-accent/10 text-accent",
                pending && "border-border text-muted-foreground",
              )}
            >
              {row.done ? (
                <RiCheckLine className="size-3.5" />
              ) : active ? (
                <RiLoader4Line className="size-3.5 animate-spin" />
              ) : (
                <Icon className="size-3.5" />
              )}
            </span>
            <div className="min-w-0">
              <p
                className={cn(
                  "text-sm leading-snug",
                  row.done || active ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {meta.label}
                {active && (
                  <span className="ml-2 text-xs text-muted-foreground">
                    <ElapsedTime start={startedAt} active />
                  </span>
                )}
              </p>
              {row.done && row.detail && row.durationMs !== undefined && (
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {row.detail} · {formatDuration(row.durationMs)}
                </p>
              )}
              {active && <p className="mt-0.5 text-[11px] text-muted-foreground">{meta.hint}</p>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** Live stage trail while an answer is being prepared. */
export function LiveThinking({ exchange }: { exchange: Exchange }) {
  const rows =
    exchange.stages.length > 0
      ? toRows(exchange.stages)
      : [{ stage: "understand" as AskStage, done: false }]

  return (
    <div className="mt-5 rounded-2xl border border-border/70 bg-background/50 p-4 md:p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="font-heading text-lg leading-tight" role="status" aria-live="polite">
            Sheria is working on your answer
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Usually 3–15 seconds · <ElapsedTime start={exchange.createdAt} active />
          </p>
        </div>
        <span className="blob mt-1 inline-block size-8 shrink-0 bg-accent/15" />
      </div>

      <div className="mt-4">
        <StageRows rows={rows} running startedAt={exchange.createdAt} />
      </div>

      <p className="mt-4 border-t border-border/60 pt-3 text-[11px] leading-relaxed text-muted-foreground">
        Every answer is checked against the retrieved law before it is shown. If nothing
        matches closely enough, Sheria refuses rather than guesses.
      </p>
    </div>
  )
}

/** Collapsible trail shown under a finished answer. */
export function AnswerTrace({ exchange }: { exchange: Exchange }) {
  if (exchange.stages.length === 0) return null
  const rows = toRows(exchange.stages)

  return (
    <details className="group mt-4 rounded-2xl border border-border/60 bg-background/40 px-4 py-3">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[11px] font-medium tracking-[0.14em] text-muted-foreground uppercase select-none [&::-webkit-details-marker]:hidden">
        <RiShieldCheckLine className="size-3.5" />
        How this answer was built
        {exchange.elapsedMs !== undefined && (
          <span className="ml-auto normal-case tracking-normal">
            {formatDuration(exchange.elapsedMs)}
          </span>
        )}
      </summary>
      <div className="mt-3">
        <StageRows rows={rows} running={false} startedAt={exchange.createdAt} />
      </div>
    </details>
  )
}
