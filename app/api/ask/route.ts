import { askSchema } from "@/lib/validation"
import { requireUserApi } from "@/lib/auth"
import { classifyQuestion } from "@/lib/classify"
import { retrieveChunks, MIN_SIMILARITY } from "@/lib/retrieval"
import { groqChatJson } from "@/lib/groq"
import { answerSchema, Answer, GENERATION_FAILED_ANSWER, noGroundingAnswer } from "@/lib/answer-schema"
import { checkAskRateLimit, clientIpFrom } from "@/lib/rate-limiter"
import { getSql } from "@/lib/db"

export const runtime = "nodejs"
export const maxDuration = 60

const ANSWER_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    situation_summary: { type: "string" },
    your_rights: {
      type: "array",
      items: {
        type: "object",
        properties: { right: { type: "string" }, source: { type: "string" } },
        required: ["right", "source"],
        additionalProperties: false,
      },
    },
    what_they_can_legally_do: {
      type: "array",
      items: {
        type: "object",
        properties: { point: { type: "string" }, source: { type: "string" } },
        required: ["point", "source"],
        additionalProperties: false,
      },
    },
    what_you_can_do: { type: "array", items: { type: "string" } },
    if_things_go_wrong: { type: "string" },
    sources: { type: "array", items: { type: "string" } },
    confidence_note: { type: "string" },
  },
  required: [
    "situation_summary",
    "your_rights",
    "what_they_can_legally_do",
    "what_you_can_do",
    "if_things_go_wrong",
    "sources",
    // Groq strict mode demands every property be listed in `required`; the
    // model simply sets it to a short "confident" note when nothing is missing.
    "confidence_note",
  ],
  additionalProperties: false,
}

const SYSTEM_PROMPT = `You are Sheria, a legal-information agent for Kenya. You answer questions about police and legal situations using ONLY the law excerpts provided below. You never answer from general knowledge.

Rules:
- Every claim in your_rights and what_they_can_legally_do must carry a citation. Copy citation strings from "CITATION:" lines EXACTLY, character for character.
- If the excerpts are thin or borderline for the question, add confidence_note explaining what is missing, and still answer only what the excerpts support.
- Write in plain, calm English a Kenyan understands. If the user writes in Sheng or a Swahili-English mix, still answer in plain English.
- Never invent law, sections, or numbers. If nothing in the excerpts supports a point, leave it out.
- This is legal information, not legal advice — reflect that in your tone, not with slogans.`

/** Streams NDJSON events so the client can render section-by-section. */
function ndjson(obj: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(obj) + "\n")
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

  // 3. Rate limit (per-user primary, per-IP secondary).
  const ip = clientIpFrom(request.headers)
  const limit = checkAskRateLimit(auth.user.id, ip)
  if (!limit.ok) {
    return Response.json(
      { error: `Rate limit reached for this ${limit.scope}. Please slow down or try again later.` },
      { status: 429 },
    )
  }

  const sql = getSql()
  const category = await classifyQuestion(question)

  // 3a. Log for the usage dashboard — deliberate no question text. Fire-and-forget.
  void sql`
    INSERT INTO question_logs (user_id, category)
    VALUES (${auth.user.id}, ${category})
  `.catch((error) => console.error("[ask] failed to log question:", error))

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        // 4-5. Embed the query (same model as ingestion) + retrieve top N.
        const { chunks } = await retrieveChunks(question, category)

        // 6. Grounding check — the single most important safety gate.
        const grounded = chunks.filter((c) => c.similarity >= MIN_SIMILARITY)
        if (grounded.length === 0) {
          controller.enqueue(ndjson({ type: "meta", category, grounded: false }))
          controller.enqueue(ndjson({ type: "answer", answer: noGroundingAnswer(question) }))
          controller.enqueue(ndjson({ type: "done", event: "no_grounding" }))
          controller.close()
          return
        }

        // 7. Build the grounded prompt with exact citation strings.
        const excerpts = grounded
          .map((c, i) => `[[${i + 1}]] CITATION: ${c.citation}\n${c.text}`)
          .join("\n\n")

        // 8. Generate with the fallback chain + structured output.
        const raw = await groqChatJson({
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            {
              role: "user",
              content: `LAW EXCERPTS:\n${excerpts}\n\nQUESTION: ${question}\n\nAnswer using only the excerpts above.`,
            },
          ],
          jsonSchema: ANSWER_JSON_SCHEMA,
          schemaName: "sheria_answer",
          maxTokens: 3000,
        })

        // 9. Validate output (Zod), retry once stricter, else refuse.
        let answer: Answer
        const firstCheck = answerSchema.safeParse(raw)
        if (!firstCheck.success) {
          try {
            const rawRetry = await groqChatJson({
              messages: [
                { role: "system", content: SYSTEM_PROMPT },
                { role: "user", content: `LAW EXCERPTS:\n${excerpts}\n\nQUESTION: ${question}` },
                { role: "assistant", content: JSON.stringify(raw) },
                {
                  role: "user",
                  content:
                    "That output was invalid. Produce ONLY the corrected JSON object matching the schema. Use citation strings copied character-for-character from CITATION: lines.",
                },
              ],
              jsonSchema: ANSWER_JSON_SCHEMA,
              schemaName: "sheria_answer",
              maxTokens: 3000,
            })
            const retryCheck = answerSchema.safeParse(rawRetry)
            answer = retryCheck.success ? retryCheck.data : GENERATION_FAILED_ANSWER
          } catch {
            answer = GENERATION_FAILED_ANSWER
          }
        } else {
          answer = firstCheck.data
        }

        // 10. Stream the validated answer, section by section.
        controller.enqueue(ndjson({ type: "meta", category, grounded: true }))
        const sections = { ...answer } as Partial<Answer>
delete sections.sources
delete sections.confidence_note
        for (const [key, value] of Object.entries(sections)) {
          if (key === "sources") continue
          controller.enqueue(ndjson({ type: "section", key, value }))
        }
        controller.enqueue(ndjson({ type: "section", key: "sources", value: answer.sources }))
        if (answer.confidence_note) {
          controller.enqueue(ndjson({ type: "section", key: "confidence_note", value: answer.confidence_note }))
        }
        controller.enqueue(ndjson({ type: "done", event: "ok", topSimilarity: Math.max(...chunks.map((c) => c.similarity)) }))
        controller.close()
      } catch (error) {
        console.error("[ask] pipeline error:", error)
        try {
          const sections = { ...GENERATION_FAILED_ANSWER } as Partial<Answer>
delete sections.sources
delete sections.confidence_note
          controller.enqueue(ndjson({ type: "meta", category: "unclear", grounded: false }))
          for (const [key, value] of Object.entries(sections)) {
            if (key === "sources") continue
            controller.enqueue(ndjson({ type: "section", key, value }))
          }
          controller.enqueue(ndjson({ type: "done", event: "error" }))
          controller.close()
        } catch {
          // Client already gone.
        }
      }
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
