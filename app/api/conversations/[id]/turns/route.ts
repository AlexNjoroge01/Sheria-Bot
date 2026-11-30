import { z } from "zod"
import { requireUserApi } from "@/lib/auth"
import { answerSchema, type Answer } from "@/lib/answer-schema"
import { QUESTION_CATEGORIES } from "@/lib/validation"
import { appendTurn } from "@/lib/conversations"

export const runtime = "nodejs"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const turnSchema = z.object({
  clientTurnId: z.string().trim().min(1).max(120),
  question: z.string().trim().min(1).max(1000),
  answer: answerSchema.partial().nullable().optional(),
  category: z.enum(QUESTION_CATEGORIES).nullable().optional(),
  outcome: z
    .enum(["ok", "no_grounding", "clarification", "citation_failed", "error"])
    .default("ok"),
  cached: z.boolean().default(false),
  elapsedMs: z.number().int().min(0).max(600_000).nullable().optional(),
})

/** Idempotently appends one completed turn to a saved conversation. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUserApi()
  if (auth.error) return auth.error

  const { id } = await params
  if (!UUID_RE.test(id)) return Response.json({ error: "Invalid conversation id" }, { status: 400 })

  const raw = await request.json().catch(() => null)
  const parsed = turnSchema.safeParse(raw)
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid turn" },
      { status: 400 },
    )
  }

  const ok = await appendTurn(auth.user.id, id, {
    clientTurnId: parsed.data.clientTurnId,
    question: parsed.data.question,
    answer: (parsed.data.answer ?? null) as Answer | null,
    category: parsed.data.category ?? null,
    outcome: parsed.data.outcome,
    cached: parsed.data.cached,
    elapsedMs: parsed.data.elapsedMs ?? null,
  })
  if (!ok) return Response.json({ error: "Conversation not found" }, { status: 404 })
  return Response.json({ ok: true })
}
