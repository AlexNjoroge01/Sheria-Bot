"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import {
  RiArrowDownLine,
  RiArrowUpLine,
  RiDownloadLine,
  RiLockLine,
  RiMenuLine,
  RiScales3Line,
  RiShieldCheckLine,
  RiStopCircleLine,
} from "@remixicon/react"
import type { AskEvent } from "@/lib/ask-pipeline"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { UserMenu } from "@/components/user-menu"
import { DisclaimerBanner } from "@/components/disclaimer-banner"
import { ChatSidebar } from "@/components/chat-sidebar"
import { ChatExchange } from "@/components/chat-message"
import {
  formatConversation,
  newId,
  titleFromQuestion,
  QUICK_SCENARIOS,
  type Answer,
  type Conversation,
  type Exchange,
  type ExchangeOutcome,
} from "@/components/chat-types"

const STORAGE_KEY = "sheria_conversations_v1"
const ACTIVE_KEY = "sheria_active_chat_v1"
const MAX_CONVERSATIONS = 30
const MAX_EXCHANGES = 40

export function ChatArea({
  user,
}: {
  user: { id: string; email: string; role: "user" | "admin" }
}) {
  const router = useRouter()
  const storageKey = `${STORAGE_KEY}:${user.id}`
  const activeKey = `${ACTIVE_KEY}:${user.id}`
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [question, setQuestion] = useState("")
  const [busy, setBusy] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [pinned, setPinned] = useState(true)
  const [loadingConversation, setLoadingConversation] = useState(false)

  const abortRef = useRef<AbortController | null>(null)
  const busyRef = useRef(false)
  const interactedRef = useRef(false)
  const serverIdsRef = useRef<Record<string, string>>({})
  const loadingIdsRef = useRef<Set<string>>(new Set())
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)

  const activeConversation = conversations.find((item) => item.id === activeId) ?? null
  const exchanges = activeConversation?.exchanges ?? []
  const lastExchange = exchanges[exchanges.length - 1]
  const memoryTurns = Math.max(
    activeConversation?.turnCount ?? 0,
    exchanges.filter((exchange) => exchange.status === "complete").length,
  )

  // ── Local cache + account-saved conversations ────────────────────────────
  useEffect(() => {
    let cancelled = false

    async function load() {
      let restored: Conversation[] = []
      try {
        const raw = window.localStorage.getItem(storageKey)
        if (raw) restored = normalizeConversations(JSON.parse(raw))
      } catch {
        // Corrupt or blocked storage is non-fatal — start with a clean slate.
      }

      for (const conversation of restored) {
        if (conversation.serverId) {
          serverIdsRef.current[conversation.id] = conversation.serverId
        }
      }

      setConversations(restored)
      const savedActive = window.localStorage.getItem(activeKey)
      const nextActive =
        savedActive && restored.some((item) => item.id === savedActive)
          ? savedActive
          : (restored[0]?.id ?? null)
      setActiveId(nextActive)
      setHydrated(true)

      // Merge the account's saved conversations so a new browser/device can
      // restore them; titles only — turns are fetched lazily when opened.
      try {
        const response = await fetch("/api/conversations")
        if (!response.ok) return
        const data = (await response.json()) as {
          conversations?: ServerConversationSummary[]
        }
        if (cancelled || !Array.isArray(data.conversations)) return

        const merged = mergeServerSummaries(restored, data.conversations)
        for (const item of data.conversations) {
          const local =
            merged.find((conversation) => conversation.serverId === item.id) ??
            merged.find((conversation) => conversation.id === item.id)
          if (local) serverIdsRef.current[local.id] = item.id
        }

        // Functional merge: preserve any conversation/answer the user created
        // while the list request was in flight.
        setConversations((previous) =>
          mergeServerSummaries(previous, data.conversations ?? []),
        )

        if (!interactedRef.current) {
          const first = data.conversations[0]
          const firstLocal = first
            ? restored.find(
                (conversation) =>
                  conversation.serverId === first.id || conversation.id === first.id,
              )
            : undefined
          const firstActiveId = firstLocal?.id ?? first?.id
          setActiveId((current) => current ?? firstActiveId ?? null)

          if (first && first.turnCount > 0) {
            const loadedLocally = Boolean(firstLocal && firstLocal.exchanges.length > 0)
            if (!loadedLocally) {
              void hydrateConversationFor({
                id: firstLocal?.id ?? first.id,
                serverId: first.id,
                title: first.title,
                createdAt: Date.parse(first.createdAt) || Date.now(),
                updatedAt: Date.parse(first.updatedAt) || Date.now(),
                exchanges: [],
                turnCount: first.turnCount,
                loaded: false,
              })
            }
          }
        }
      } catch {
        // Offline/failed sync: the local cache still works.
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [activeKey, storageKey])

  async function hydrateConversationFor(conversation: Conversation) {
    const serverId = conversation.serverId ?? conversation.id
    if (!serverId || conversation.loaded === true) return
    if (loadingIdsRef.current.has(conversation.id)) return

    loadingIdsRef.current.add(conversation.id)
    setLoadingConversation(true)
    try {
      const response = await fetch(`/api/conversations/${serverId}`)
      if (!response.ok) throw new Error(`Could not load conversation (${response.status})`)
      const data = (await response.json()) as { conversation: ServerConversationDetail }
      const mapped = mapServerConversation(data.conversation)
      serverIdsRef.current[conversation.id] = data.conversation.id
      serverIdsRef.current[mapped.id] = data.conversation.id
      setConversations((previous) =>
        previous.map((item) =>
          item.id === conversation.id
            ? { ...mapped, id: conversation.id, serverId: data.conversation.id, loaded: true }
            : item,
        ),
      )
    } catch {
      toast.error("Could not load that saved conversation.")
      setConversations((previous) =>
        previous.map((item) =>
          item.id === conversation.id ? { ...item, loaded: true } : item,
        ),
      )
    } finally {
      loadingIdsRef.current.delete(conversation.id)
      setLoadingConversation(loadingIdsRef.current.size > 0)
    }
  }

  useEffect(() => {
    if (!hydrated) return
    const timeout = setTimeout(() => {
      try {
        const persistable = conversations
          .map((conversation) => ({
            ...conversation,
            exchanges: conversation.exchanges
              .filter((exchange) => exchange.status !== "streaming")
              .slice(-MAX_EXCHANGES),
          }))
          .filter((conversation) => conversation.exchanges.length > 0)
          .slice(0, MAX_CONVERSATIONS)

        window.localStorage.setItem(storageKey, JSON.stringify(persistable))
        if (activeId && persistable.some((item) => item.id === activeId)) {
          window.localStorage.setItem(activeKey, activeId)
        } else {
          window.localStorage.removeItem(activeKey)
        }
      } catch {
        // Quota or blocked storage: the in-memory chat still works.
      }
    }, 300)
    return () => clearTimeout(timeout)
  }, [conversations, activeId, hydrated, activeKey, storageKey])

  // ── Auto-scroll, but never fight the reader ───────────────────────────────
  useEffect(() => {
    if (!pinned) return
    const element = scrollRef.current
    if (!element) return
    requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight
    })
  }, [conversations, pinned])

  // ── Composer auto-resize ──────────────────────────────────────────────────
  useEffect(() => {
    const element = composerRef.current
    if (!element) return
    element.style.height = "auto"
    element.style.height = `${Math.min(element.scrollHeight, 192)}px`
  }, [question])

  // ── "/" focuses the composer ──────────────────────────────────────────────
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable
      ) {
        return
      }
      event.preventDefault()
      composerRef.current?.focus()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  function patchExchange(
    conversationId: string,
    exchangeId: string,
    patch: Partial<Exchange> | ((exchange: Exchange) => Partial<Exchange>),
  ) {
    setConversations((previous) =>
      previous.map((conversation) => {
        if (conversation.id !== conversationId) return conversation
        return {
          ...conversation,
          updatedAt: Date.now(),
          exchanges: conversation.exchanges.map((exchange) => {
            if (exchange.id !== exchangeId) return exchange
            return {
              ...exchange,
              ...(typeof patch === "function" ? patch(exchange) : patch),
            }
          }),
        }
      }),
    )
  }

  async function ask(
    rawQuestion: string,
    options: { replaceExchangeId?: string; conversationId?: string } = {},
  ) {
    const text = rawQuestion.trim()
    if (!text) return
    if (busyRef.current) {
      toast.info("Sheria is still answering — stop the current answer or wait a moment.")
      return
    }
    if (loadingConversation) {
      toast.info("Still loading this saved conversation — one moment.")
      return
    }
    if (activeConversation?.loaded === false) {
      void hydrateConversationFor(activeConversation)
      toast.info("Loading this saved conversation — one moment.")
      return
    }
    if (text.length < 3) {
      toast.info("Please add a little more detail to your question.")
      return
    }

    interactedRef.current = true
    const conversationId = options.conversationId ?? activeId ?? newId()
    const existing = conversations.find((item) => item.id === conversationId)
    const serverId = serverIdsRef.current[conversationId] ?? existing?.serverId
    let priorExchanges = existing?.exchanges ?? []

    if (options.replaceExchangeId) {
      const index = priorExchanges.findIndex((item) => item.id === options.replaceExchangeId)
      if (index >= 0) priorExchanges = priorExchanges.slice(0, index)
    }

    const history = priorExchanges
      .filter((exchange) => exchange.status === "complete" && exchange.answer.situation_summary)
      .slice(-3)
      .map((exchange) => ({
        question: exchange.question.slice(0, 500),
        situation_summary: (exchange.answer.situation_summary ?? "").slice(0, 500),
      }))

    const now = Date.now()
    const exchange: Exchange = {
      id: newId(),
      question: text,
      meta: {},
      answer: {},
      status: "streaming",
      stages: [],
      createdAt: now,
    }

    setConversations((previous) => {
      const current = previous.find((item) => item.id === conversationId)
      if (!current) {
        return [
          {
            id: conversationId,
            title: titleFromQuestion(text),
            createdAt: now,
            updatedAt: now,
            exchanges: [exchange],
          },
          ...previous,
        ].slice(0, MAX_CONVERSATIONS)
      }

      const replaceIndex = options.replaceExchangeId
        ? current.exchanges.findIndex((item) => item.id === options.replaceExchangeId)
        : -1
      const nextExchanges =
        replaceIndex >= 0
          ? [...current.exchanges.slice(0, replaceIndex), exchange]
          : [...current.exchanges, exchange].slice(-MAX_EXCHANGES)

      return previous.map((item) =>
        item.id === conversationId
          ? {
              ...item,
              title:
                item.exchanges.length === 0 ? titleFromQuestion(text) : item.title,
              updatedAt: now,
              exchanges: nextExchanges,
            }
          : item,
      )
    })

    setActiveId(conversationId)
    setQuestion("")
    setPinned(true)
    setBusy(true)
    busyRef.current = true

    const controller = new AbortController()
    abortRef.current = controller
    let sawDone = false
    const streamedAnswer: Record<string, unknown> = {}
    let streamedCategory: string | undefined
    let streamedOutcome: Exchange["outcome"]
    let streamedCached = false
    let streamedElapsed: number | undefined

    try {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          serverId
            ? { question: text, conversationId: serverId, history }
            : { question: text, history },
        ),
        signal: controller.signal,
      })

      if (!response.ok) {
        if (response.status === 401) {
          toast.error("Your session expired. Please sign in again.")
          router.push("/login")
          throw new Error("Your session expired. Please sign in again.")
        }
        const data = (await response.json().catch(() => ({}))) as { error?: string }
        const retryAfter = response.headers.get("Retry-After")
        const message = data.error ?? `The request failed (${response.status}).`
        throw new Error(
          retryAfter ? `${message} Try again in ${retryAfter} seconds.` : message,
        )
      }

      if (!response.body) throw new Error("The answer stream could not be opened.")

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""

      const apply = (event: AskEvent) => {
        if (event.type === "ping") return

        if (event.type === "stage") {
          patchExchange(conversationId, exchange.id, (current) => ({
            stages: [
              ...current.stages,
              {
                stage: event.stage,
                status: event.status,
                detail: event.detail,
                at: Date.now(),
              },
            ],
          }))
          return
        }

        if (event.type === "meta") {
          streamedCategory = event.category
          patchExchange(conversationId, exchange.id, {
            meta: { category: event.category, grounded: event.grounded },
          })
          return
        }

        if (event.type === "section") {
          streamedAnswer[event.key] = event.value
          patchExchange(conversationId, exchange.id, (current) => {
            const answer = { ...current.answer } as Record<string, unknown>
            answer[event.key] = event.value
            return { answer: answer as Answer }
          })
          return
        }

        // done
        sawDone = true
        streamedOutcome = event.event
        streamedCached = Boolean(event.cached)
        streamedElapsed = event.elapsedMs
        if (event.event === "no_grounding") {
          toast.message("No confident law match", {
            description: "Sheria refused to guess — the indexed law does not cover this clearly yet.",
          })
        } else if (event.event === "clarification") {
          toast.message("One more detail needed", {
            description: "Sheria asked a clarifying question instead of guessing.",
          })
        } else if (event.event === "citation_failed") {
          toast.message("Answer withheld", {
            description: "The citations could not be verified against the retrieved law.",
          })
        } else if (event.event === "error") {
          toast.message("The answer could not be completed", {
            description: "Nothing was invented. You can try again.",
          })
        }

        patchExchange(conversationId, exchange.id, (current) => ({
          status:
            event.event === "error" && !current.answer.situation_summary
              ? "error"
              : "complete",
          outcome: event.event,
          cached: Boolean(event.cached),
          elapsedMs: event.elapsedMs,
          error:
            event.event === "error" && !current.answer.situation_summary
              ? "The answer stream ended before a validated answer was produced."
              : undefined,
        }))
      }

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newlineIndex: number
        while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newlineIndex).trim()
          buffer = buffer.slice(newlineIndex + 1)
          if (!line) continue
          try {
            apply(JSON.parse(line) as AskEvent)
          } catch {
            // Ignore a malformed partial line; the next chunk may complete it.
          }
        }
      }

      if (buffer.trim()) {
        try {
          apply(JSON.parse(buffer) as AskEvent)
        } catch {
          // Streaming ended mid-event; the missing done handler below applies.
        }
      }

      if (!sawDone) {
        patchExchange(conversationId, exchange.id, {
          status: "error",
          error: "The stream ended before the answer was complete. Nothing partial was kept.",
        })
      }

      // Account memory: backfill any completed local turns that have never
      // been saved, then save this answer. Failure is non-fatal.
      if (sawDone && streamedAnswer.situation_summary) {
        const unsynced = priorExchanges
          .filter(
            (item) =>
              item.status === "complete" &&
              !item.synced &&
              item.answer.situation_summary !== undefined,
          )
          .map((item) => ({
            exchangeId: item.id,
            question: item.question,
            answer: item.answer,
            category: item.meta.category,
            outcome: (item.outcome ?? "ok") as ExchangeOutcome,
            cached: Boolean(item.cached),
            elapsedMs: item.elapsedMs,
          }))

        await syncConversationMemory({
          localConversationId: conversationId,
          title: existing?.title ?? titleFromQuestion(text),
          turns: [
            ...unsynced,
            {
              exchangeId: exchange.id,
              question: text,
              answer: streamedAnswer as Answer,
              category: streamedCategory,
              outcome: (streamedOutcome ?? "ok") as ExchangeOutcome,
              cached: streamedCached,
              elapsedMs: streamedElapsed,
            },
          ],
        })
      }
    } catch (error) {
      if (controller.signal.aborted) {
        patchExchange(conversationId, exchange.id, { status: "stopped" })
      } else {
        const message =
          error instanceof Error ? error.message : "Something went wrong while getting the answer."
        patchExchange(conversationId, exchange.id, { status: "error", error: message })
        if (!message.toLowerCase().includes("session expired")) {
          toast.error(message)
        }
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      busyRef.current = false
      setBusy(false)
      requestAnimationFrame(() => composerRef.current?.focus())
    }
  }

  async function syncConversationMemory(input: {
    localConversationId: string
    title: string
    turns: {
      exchangeId: string
      question: string
      answer: Answer
      category?: string
      outcome: ExchangeOutcome
      cached?: boolean
      elapsedMs?: number
    }[]
  }) {
    if (input.turns.length === 0) return

    try {
      let serverId = serverIdsRef.current[input.localConversationId]
      if (!serverId) {
        const response = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: input.title }),
        })
        if (!response.ok) return
        const data = (await response.json()) as { conversation?: { id?: string } }
        if (!data.conversation?.id) return
        serverId = data.conversation.id
        serverIdsRef.current[input.localConversationId] = serverId
        const id = serverId
        setConversations((previous) =>
          previous.map((conversation) =>
            conversation.id === input.localConversationId
              ? { ...conversation, serverId: id, turnCount: conversation.turnCount ?? 0 }
              : conversation,
          ),
        )
      }

      for (const turn of input.turns) {
        const response = await fetch(`/api/conversations/${serverId}/turns`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientTurnId: turn.exchangeId,
            question: turn.question,
            answer: turn.answer,
            category: turn.category ?? null,
            outcome: turn.outcome,
            cached: Boolean(turn.cached),
            elapsedMs: turn.elapsedMs ?? null,
          }),
        })
        if (response.ok) {
          patchExchange(input.localConversationId, turn.exchangeId, { synced: true })
        }
      }

      setConversations((previous) =>
        previous.map((conversation) =>
          conversation.id === input.localConversationId
            ? {
                ...conversation,
                updatedAt: Date.now(),
                turnCount: conversation.exchanges.filter(
                  (exchange) => exchange.status === "complete",
                ).length,
              }
            : conversation,
        ),
      )
    } catch (error) {
      console.warn("[chat] cloud save failed; local history still works:", error)
    }
  }

  function stop() {
    if (!abortRef.current) return
    toast.info("Stopping the answer…")
    abortRef.current.abort()
  }

  function startNewChat() {
    if (busyRef.current) {
      toast.info("Stop the current answer first, or wait for it to finish.")
      return
    }
    interactedRef.current = true
    setActiveId(null)
    setQuestion("")
    setSidebarOpen(false)
    setPinned(true)
    requestAnimationFrame(() => composerRef.current?.focus())
  }

  function selectConversation(id: string) {
    if (busyRef.current) {
      toast.info("Sheria is still answering — stop it or wait a moment.")
      return
    }
    interactedRef.current = true
    const conversation = conversations.find((item) => item.id === id)
    if (conversation?.loaded === false) void hydrateConversationFor(conversation)
    setActiveId(id)
    setQuestion("")
    setSidebarOpen(false)
    setPinned(true)
    requestAnimationFrame(() => {
      const element = scrollRef.current
      if (element) element.scrollTop = element.scrollHeight
      composerRef.current?.focus()
    })
  }

  function retryExchange(target: Exchange) {
    if (busyRef.current) return
    const isLast = exchanges[exchanges.length - 1]?.id === target.id
    // Completed turns are already saved as memory, so re-asking appends a new
    // turn instead of silently truncating later saved turns. Failed/stopped
    // turns were never saved, so replacing the last one is safe.
    if (target.status !== "complete" && isLast) {
      void ask(target.question, {
        replaceExchangeId: target.id,
        conversationId: activeId ?? undefined,
      })
      return
    }
    void ask(target.question)
  }

  async function deleteConversation(id: string) {
    if (busyRef.current) {
      toast.info("Stop the current answer before deleting a conversation.")
      return
    }
    const removed = conversations.find((item) => item.id === id)
    if (!removed) return

    const serverId = serverIdsRef.current[id] ?? removed.serverId
    if (serverId) {
      try {
        const response = await fetch(`/api/conversations/${serverId}`, { method: "DELETE" })
        if (!response.ok && response.status !== 404) {
          toast.error("Could not delete that saved conversation.")
          return
        }
      } catch {
        toast.error("Could not reach the server to delete that conversation.")
        return
      }
    }

    delete serverIdsRef.current[id]
    setConversations((previous) => previous.filter((item) => item.id !== id))
    if (activeId === id) setActiveId(null)
    toast.success("Conversation deleted.")
  }

  async function clearAllConversations() {
    if (busyRef.current) {
      toast.info("Stop the current answer before clearing your chats.")
      return
    }
    try {
      const response = await fetch("/api/conversations", { method: "DELETE" })
      if (!response.ok) throw new Error(`Delete failed (${response.status})`)
    } catch {
      toast.error("Could not clear saved chats. Nothing was removed.")
      return
    }
    serverIdsRef.current = {}
    setConversations([])
    setActiveId(null)
    toast.success("All saved conversations deleted.")
  }

  function exportConversation() {
    if (!activeConversation) return
    const markdown = formatConversation(activeConversation)
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `sheria-${activeConversation.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "conversation"}.md`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    toast.success("Transcript downloaded.")
  }

  function submitQuestion() {
    if (busy) return
    if (loadingConversation) {
      toast.info("Still loading this saved conversation — one moment.")
      return
    }
    if (question.trim().length < 3) {
      toast.info("Please add a little more detail to your question.")
      return
    }
    void ask(question)
  }

  function jumpToLatest() {
    setPinned(true)
    const element = scrollRef.current
    if (element) element.scrollTo({ top: element.scrollHeight, behavior: "smooth" })
  }

  const greeting = user.email.split("@")[0]

  if (!hydrated) {
    return (
      <div className="flex h-dvh overflow-hidden bg-background">
        <div className="hidden w-64 shrink-0 border-r border-border/70 bg-[#F1ECE4] md:block" />
        <div className="flex flex-1 flex-col">
          <div className="flex h-16 items-center border-b border-border/40 px-5">
            <div className="h-3 w-36 animate-pulse rounded-full bg-secondary" />
          </div>
          <div className="w-full flex-1 px-5 py-10 md:px-10">
            <div className="mt-24 max-w-xl space-y-4">
              <div className="h-3 w-24 animate-pulse rounded-full bg-secondary" />
              <div className="h-10 w-2/3 animate-pulse rounded-full bg-secondary" />
              <div className="h-4 w-1/2 animate-pulse rounded-full bg-secondary" />
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <aside className="hidden w-64 shrink-0 border-r border-border/70 md:block">
        <ChatSidebar
          conversations={conversations}
          activeId={activeId}
          role={user.role}
          onSelect={selectConversation}
          onNew={startNewChat}
          onDelete={deleteConversation}
          onClearAll={clearAllConversations}
        />
      </aside>

      {sidebarOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div
            className="absolute inset-0 bg-foreground/20 backdrop-blur-[2px]"
            onClick={() => setSidebarOpen(false)}
            aria-hidden
          />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-border/70 shadow-[16px_0_60px_rgb(27_26_23/15%)]">
            <ChatSidebar
              conversations={conversations}
              activeId={activeId}
              role={user.role}
              onSelect={selectConversation}
              onNew={startNewChat}
              onDelete={deleteConversation}
              onClearAll={clearAllConversations}
              onClose={() => setSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      <main className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center justify-between gap-3 px-4 md:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open conversations"
              className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground md:hidden"
            >
              <RiMenuLine className="size-5" />
            </button>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {activeConversation?.title ?? "New conversation"}
              </p>
              <p className="hidden text-[11px] text-muted-foreground sm:block">
                {memoryTurns > 0
                  ? `Memory on · ${memoryTurns} saved turn${memoryTurns === 1 ? "" : "s"}`
                  : "Grounded in Kenyan law · legal information, not legal advice"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {activeConversation &&
              activeConversation.exchanges.some((exchange) => exchange.status === "complete") && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-full text-muted-foreground"
                  onClick={exportConversation}
                >
                  <RiDownloadLine />
                  <span className="hidden sm:inline">Export</span>
                </Button>
              )}
            <UserMenu email={user.email} role={user.role} />
          </div>
        </header>

        <div
          ref={scrollRef}
          onScroll={(event) => {
            const element = event.currentTarget
            const distance =
              element.scrollHeight - element.scrollTop - element.clientHeight
            setPinned(distance < 120)
          }}
          className="flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]"
        >
          {loadingConversation ? (
            <ConversationLoading />
          ) : exchanges.length === 0 ? (
            <EmptyState greeting={greeting} onAsk={(value) => void ask(value)} onFocus={() => composerRef.current?.focus()} />
          ) : (
            <div className="flex w-full flex-col gap-9 px-5 pt-4 pb-10 md:px-10">
              {exchanges.map((exchange, index) => (
                <ChatExchange
                  key={exchange.id}
                  exchange={exchange}
                  isLast={index === exchanges.length - 1}
                  busy={busy}
                  onRetry={retryExchange}
                  onFollowUp={(value) => void ask(value)}
                />
              ))}
              {lastExchange?.status === "complete" &&
                lastExchange.outcome === "clarification" && (
                  <p className="-mt-4 pl-0 text-xs text-muted-foreground sm:pl-12">
                    Answer the question above in a new message and Sheria will search the law again.
                  </p>
                )}
            </div>
          )}
        </div>

        {!pinned && (
          <button
            type="button"
            onClick={jumpToLatest}
            className="absolute right-4 bottom-[9.5rem] z-10 inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-[11px] text-muted-foreground shadow-[0_6px_24px_rgb(27_26_23/10%)] transition-colors hover:text-foreground md:right-6"
          >
            <RiArrowDownLine className="size-3.5" />
            Latest
          </button>
        )}

        <div className="shrink-0 px-4 pb-3 md:px-10">
          <div className="w-full">
            <DisclaimerBanner />
            <form
              onSubmit={(event) => {
                event.preventDefault()
                submitQuestion()
              }}
              className="rounded-3xl border border-border bg-card p-2 shadow-[0_14px_50px_rgb(27_26_23/8%)] focus-within:border-foreground/20"
            >
              <div className="flex items-end gap-2">
                <textarea
                  ref={composerRef}
                  value={question}
                  onChange={(event) => setQuestion(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault()
                      submitQuestion()
                    }
                  }}
                  rows={1}
                  maxLength={1000}
                  placeholder="Ask about a traffic stop, an arrest, a search…"
                  aria-label="Ask Sheria a legal question"
                  className="max-h-48 min-h-11 flex-1 resize-none bg-transparent px-3 py-2.5 text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground/70 disabled:opacity-60"
                />
                {busy ? (
                  <Button
                    type="button"
                    onClick={stop}
                    variant="outline"
                    className="h-11 shrink-0 rounded-full"
                  >
                    <RiStopCircleLine />
                    Stop
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    disabled={question.trim().length < 3 || loadingConversation}
                    className="h-11 shrink-0 rounded-full bg-primary px-4"
                    aria-label="Send question"
                  >
                    <RiArrowUpLine />
                    <span className="hidden sm:inline">Ask</span>
                  </Button>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 px-3 pb-1">
                <p className="text-[10px] text-muted-foreground">
                  Enter to send · Shift+Enter for a new line
                  <span className="hidden sm:inline"> · Press / to focus</span>
                </p>
                {question.length > 800 && (
                  <span className="text-[10px] text-muted-foreground tabular-nums">
                    {question.length}/1000
                  </span>
                )}
              </div>
            </form>
          </div>
        </div>
      </main>
    </div>
  )
}

function ConversationLoading() {
  return (
    <div className="w-full px-5 py-10 md:px-10">
      <p className="eyebrow">Loading saved conversation</p>
      <div className="mt-6 rounded-3xl border border-border/70 bg-card p-6 md:p-8">
        <Skeleton className="h-4 w-44" />
        <Skeleton className="mt-5 h-24 w-full rounded-2xl" />
        <Skeleton className="mt-3 h-24 w-full rounded-2xl" />
        <Skeleton className="mt-3 h-14 w-2/3 rounded-2xl" />
      </div>
    </div>
  )
}

function EmptyState({
  greeting,
  onAsk,
  onFocus,
}: {
  greeting: string
  onAsk: (question: string) => void
  onFocus: () => void
}) {
  return (
    <div className="flex min-h-full w-full flex-col justify-center px-6 py-10 md:px-10">
      <p className="eyebrow">Sheria — grounded in Kenyan law</p>
      <h1 className="mt-3 font-heading text-4xl leading-tight font-normal md:text-5xl">
        Hello {greeting}. What is the situation?
      </h1>
      <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-muted-foreground">
        Describe it plainly — a Sheng–English mix is fine. Sheria answers from the law
        and shows you the exact article or section it used. It will refuse rather than
        guess when the law does not match.
      </p>

      <div className="mt-8 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
        {QUICK_SCENARIOS.map((scenario) => (
          <button
            key={scenario.label}
            type="button"
            onClick={() => (scenario.question ? onAsk(scenario.question) : onFocus())}
            className="group flex flex-col items-start rounded-2xl border border-border bg-card px-4 py-3.5 text-left transition-all hover:-translate-y-0.5 hover:border-foreground/15 hover:shadow-[0_10px_30px_rgb(27_26_23/7%)]"
          >
            <span className="text-sm font-medium text-foreground">{scenario.label}</span>
            <span className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {scenario.description}
            </span>
          </button>
        ))}
      </div>

      <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <RiScales3Line className="size-3.5 text-accent" /> Cites the exact article or section
        </span>
        <span className="inline-flex items-center gap-1.5">
          <RiShieldCheckLine className="size-3.5 text-accent" /> Refuses when the law does not match
        </span>
        <span className="inline-flex items-center gap-1.5">
          <RiLockLine className="size-3.5 text-accent" /> Chats stay in this browser
        </span>
      </div>
    </div>
  )
}

function normalizeConversations(raw: unknown): Conversation[] {
  if (!Array.isArray(raw)) return []
  const conversations: Conversation[] = []

  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const candidate = item as Partial<Conversation>
    if (typeof candidate.id !== "string" || !Array.isArray(candidate.exchanges)) continue

    const exchanges: Exchange[] = []
    for (const entry of candidate.exchanges) {
      if (!entry || typeof entry !== "object") continue
      const exchange = entry as Partial<Exchange>
      if (typeof exchange.id !== "string" || typeof exchange.question !== "string") continue
      const answer = (exchange.answer ?? {}) as Answer
      const status: Exchange["status"] =
        exchange.status === "streaming"
          ? answer.situation_summary
            ? "complete"
            : "stopped"
          : exchange.status === "complete" ||
              exchange.status === "stopped" ||
              exchange.status === "error"
            ? exchange.status
            : "error"
      exchanges.push({
        id: exchange.id,
        question: exchange.question,
        meta:
          exchange.meta && typeof exchange.meta === "object" ? exchange.meta : {},
        answer,
        status,
        outcome: exchange.outcome,
        stages: Array.isArray(exchange.stages) ? exchange.stages : [],
        error: exchange.error,
        cached: Boolean(exchange.cached),
        elapsedMs:
          typeof exchange.elapsedMs === "number" ? exchange.elapsedMs : undefined,
        synced: Boolean(exchange.synced),
        createdAt:
          typeof exchange.createdAt === "number" ? exchange.createdAt : Date.now(),
      })
    }

    conversations.push({
      id: candidate.id,
      serverId:
        typeof candidate.serverId === "string" ? candidate.serverId : undefined,
      title:
        typeof candidate.title === "string" && candidate.title.trim()
          ? candidate.title
          : "Conversation",
      createdAt:
        typeof candidate.createdAt === "number" ? candidate.createdAt : Date.now(),
      updatedAt:
        typeof candidate.updatedAt === "number" ? candidate.updatedAt : Date.now(),
      exchanges: exchanges.slice(-MAX_EXCHANGES),
      turnCount:
        typeof candidate.turnCount === "number" ? candidate.turnCount : undefined,
      loaded:
        exchanges.length > 0 ? true : candidate.loaded === true,
    })
  }

  return conversations
    .filter((conversation) => conversation.exchanges.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_CONVERSATIONS)
}

type ServerConversationSummary = {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  turnCount: number
}

type ServerTurn = {
  id: string
  clientTurnId: string
  question: string
  answer: Answer | null
  category: string | null
  outcome: ExchangeOutcome
  cached: boolean
  elapsedMs: number | null
  createdAt: string
}

type ServerConversationDetail = ServerConversationSummary & {
  turns: ServerTurn[]
}

function mergeServerSummaries(
  local: Conversation[],
  remote: ServerConversationSummary[],
): Conversation[] {
  const merged = [...local]

  for (const item of remote) {
    const index = merged.findIndex(
      (conversation) =>
        conversation.serverId === item.id || conversation.id === item.id,
    )
    const updatedAt = Date.parse(item.updatedAt)
    const createdAt = Date.parse(item.createdAt)

    if (index >= 0) {
      const existing = merged[index]
      const loaded =
        existing.exchanges.length > 0 || item.turnCount === 0
          ? true
          : (existing.loaded ?? false)
      merged[index] = {
        ...existing,
        serverId: item.id,
        title: item.title || existing.title,
        createdAt: Number.isFinite(createdAt) ? createdAt : existing.createdAt,
        updatedAt: Number.isFinite(updatedAt)
          ? Math.max(existing.updatedAt, updatedAt)
          : existing.updatedAt,
        turnCount: item.turnCount,
        loaded,
      }
    } else {
      merged.push({
        id: item.id,
        serverId: item.id,
        title: item.title,
        createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
        exchanges: [],
        turnCount: item.turnCount,
        loaded: item.turnCount === 0,
      })
    }
  }

  return merged.sort((a, b) => b.updatedAt - a.updatedAt)
}

function mapServerConversation(detail: ServerConversationDetail): Conversation {
  const exchanges: Exchange[] = detail.turns.map((turn) => {
    const answer = (turn.answer ?? {}) as Answer
    const status: Exchange["status"] = turn.answer
      ? "complete"
      : turn.outcome === "error"
        ? "error"
        : "stopped"
    return {
      id: turn.clientTurnId || turn.id,
      question: turn.question,
      meta: {
        category: turn.category ?? undefined,
        grounded: turn.outcome === "ok",
      },
      answer,
      status,
      outcome: turn.outcome,
      stages: [],
      error: status === "error" ? "This turn could not be completed." : undefined,
      cached: turn.cached,
      elapsedMs: turn.elapsedMs ?? undefined,
      synced: true,
      createdAt: Date.parse(turn.createdAt) || Date.now(),
    }
  })

  return {
    id: detail.id,
    serverId: detail.id,
    title: detail.title,
    createdAt: Date.parse(detail.createdAt) || Date.now(),
    updatedAt: Date.parse(detail.updatedAt) || Date.now(),
    exchanges: exchanges.slice(-MAX_EXCHANGES),
    turnCount: detail.turnCount,
    loaded: true,
  }
}