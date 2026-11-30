import { askSchema } from "@/lib/validation"
import { requireUserApi } from "@/lib/auth"
import { runAskPipeline, type AskEvent } from "@/lib/ask-pipeline"
import { checkAskRateLimit, clientIpFrom } from "@/lib/rate-limiter"
import { conversationExists, getConversationHistory } from "@/lib/conversations"

export const runtime = "nodejs"
export const maxDuration = 60

/** Streams NDJSON events so the client can render section-by-section. */
function ndjson(event: AskEvent): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(event) + "\n")
}

export async function POST(request: Request) {
  // 1. Verify session — before spending any quota.
  const auth = await requireUserApi()
  if (auth.error) return auth.error

  // 2. Validate request.
  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 })
  }
  const parsed = askSchema.safeParse(payload)
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid question" },
      { status: 400 },
    )
  }
  const question = parsed.data.question
  let history = parsed.data.history ?? []

  // 3. Rate limit (per-user, per-IP, and shared provider budgets).
  const ip = clientIpFrom(request.headers)
  const limit = await checkAskRateLimit(auth.user.id, ip)
  if (!limit.ok) {
    return Response.json(
      { error: limit.message },
      {
        status: 429,
        headers: { "Retry-After": String(limit.retryAfterSeconds) },
      },
    )
  }

  // Account-saved memory: when the client supplies a conversation id, the
  // server-loaded turns are authoritative (up to MEMORY_MAX_TURNS).
  if (parsed.data.conversationId) {
    try {
      const owned = await conversationExists(auth.user.id, parsed.data.conversationId)
      if (!owned) {
        return Response.json({ error: "Conversation not found" }, { status: 404 })
      }
      const savedHistory = await getConversationHistory(
        auth.user.id,
        parsed.data.conversationId,
      )
      // Server memory is authoritative; the client's 3-turn fallback covers a
      // first turn whose sync has not landed yet.
      history = savedHistory.length > 0 ? savedHistory : (parsed.data.history ?? [])
    } catch (error) {
      console.error("[ask] saved conversation lookup failed:", error)
      history = parsed.data.history ?? []
    }
  }

  // 4–10. Classification, retrieval, grounding, generation, validation.
  // The stream is opened first so stage events reach the browser while the
  // pipeline is still working, instead of after the whole answer is ready.
  let closed = false
  let heartbeat: ReturnType<typeof setInterval> | undefined

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AskEvent) => {
        if (closed) return
        try {
          controller.enqueue(ndjson(event))
        } catch {
          closed = true
        }
      }

      // Keeps intermediaries (and the UI's elapsed timer) alive during slow
      // generation. The payload carries no question or answer text.
      heartbeat = setInterval(() => send({ type: "ping", at: Date.now() }), 8000)
      send({ type: "ping", at: Date.now() })

      try {
        const { events } = await runAskPipeline(question, {
          userId: auth.user.id,
          history,
          onEvent: send,
        })
        for (const event of events) send(event)
      } catch (error) {
        console.error("[ask] route stream error:", error)
        send({ type: "done", event: "error" })
      } finally {
        if (heartbeat) clearInterval(heartbeat)
        try {
          controller.close()
        } catch {
          // Client already disconnected.
        }
      }
    },
    cancel() {
      closed = true
      if (heartbeat) clearInterval(heartbeat)
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  })
}
