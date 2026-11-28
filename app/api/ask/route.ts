import { askSchema } from "@/lib/validation"
import { requireUserApi } from "@/lib/auth"
import { runAskPipeline, type AskEvent } from "@/lib/ask-pipeline"
import { checkAskRateLimit, clientIpFrom } from "@/lib/rate-limiter"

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
  const history = parsed.data.history ?? []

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

  // 4–10. Classification, retrieval, grounding, generation, validation.
  const { events } = await runAskPipeline(question, { userId: auth.user.id, history })

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(ndjson(event))
      controller.close()
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  })
}
