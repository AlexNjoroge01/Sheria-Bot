import { classifyQuestion } from "@/lib/classify"
import { isAmbiguous, retrieveChunks, type RetrievedChunk } from "@/lib/retrieval"
import { chatMaxCompletionTokens, type UsageInfo } from "@/lib/groq"
import { generateAnswerJson } from "@/lib/generate"
import { verifyAnswer, type CitationVerification } from "@/lib/verify-answer"
import { rewriteQuestion } from "@/lib/rewrite"
import { currentCorpusVersion, getCachedAnswer, setCachedAnswer } from "@/lib/answer-cache"
import {
  answerSchema,
  type Answer,
  CITATION_FAILED_ANSWER,
  GENERATION_FAILED_ANSWER,
  clarificationAnswer,
  noGroundingAnswer,
} from "@/lib/answer-schema"
import { getSql } from "@/lib/db"
import type { HistoryTurn, QuestionCategory } from "@/lib/validation"

/**
 * The retrieval + generation pipeline, extracted from the route handler so the
 * eval harness can call it with diagnostics and later phases (memory, cache,
 * verification) have one place to live. The route stays responsible for auth,
 * Zod request validation and rate limiting; everything after that is here.
 *
 * Blueprint Section 7 steps 3–10.
 */

/** Coarse stages the browser renders as a live progress trail. */
export type AskStage = "cache" | "understand" | "search" | "ground" | "write" | "verify"

export type AskEvent =
  | { type: "stage"; stage: AskStage; status: "start" | "done"; detail?: string }
  | { type: "meta"; category: QuestionCategory; grounded: boolean }
  | { type: "section"; key: keyof Answer; value: unknown }
  | { type: "ping"; at: number }
  | {
      type: "done"
      event: "ok" | "no_grounding" | "clarification" | "citation_failed" | "error"
      topSimilarity?: number
      /** Wall-clock time for the pipeline, used for the “answered in” label. */
      elapsedMs?: number
      /** True when the answer came from the standalone-question cache. */
      cached?: boolean
    }

export type RefusalReason =
  | "no_grounding"
  | "unclear"
  | "citation_failed"
  | "generation_failed"
  | "pipeline_error"
  | null

export type CitationVerificationSummary = {
  validity: number | null
  totalCitations: number
  validCitations: number
  droppedClaims: number
  unsupportedSources: number
  weakClaims: number
  repaired: boolean
}

export type AskDiagnostics = {
  category: QuestionCategory
  refused: boolean
  refusalReason: RefusalReason
  /** All top-N candidates, before the grounding floor. */
  retrieved: RetrievedChunk[]
  /** Candidates that cleared MIN_SIMILARITY and were sent to the model. */
  groundedRetrieved: RetrievedChunk[]
  answer: Answer | null
  provider: string | null
  model: string | null
  citationVerification: CitationVerificationSummary | null
  usage: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
  timings: {
    rewriteMs: number
    classifyMs: number
    retrieveMs: number
    generateMs: number
    totalMs: number
  }
}

export type RunAskOptions = {
  /** When present, one category row is written to question_logs. */
  userId?: string
  /** Up to three prior {question, situation_summary} pairs. Never persisted. */
  history?: HistoryTurn[]
  /** Defaults to true when a userId is supplied. Eval passes false anyway. */
  logQuestion?: boolean
  /** Defaults to true when a userId is supplied. */
  logGeneration?: boolean
  /** Standalone-question answer cache. Defaults to true; eval disables it. */
  useCache?: boolean
  /**
   * Receives pipeline events as they happen so an HTTP route can stream live
   * progress (cache → understand → search → ground → write → verify).
   * The eval harness leaves this unset.
   */
  onEvent?: (event: AskEvent) => void
}

export type RunAskResult = {
  events: AskEvent[]
  diagnostics: AskDiagnostics
}

export const ANSWER_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    situation_summary: { type: "string" },
    your_rights: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        properties: { right: { type: "string" }, source: { type: "string" } },
        required: ["right", "source"],
        additionalProperties: false,
      },
    },
    what_they_can_legally_do: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        properties: { point: { type: "string" }, source: { type: "string" } },
        required: ["point", "source"],
        additionalProperties: false,
      },
    },
    what_you_can_do: { type: "array", maxItems: 8, items: { type: "string" } },
    if_things_go_wrong: { type: "string" },
    sources: { type: "array", maxItems: 12, items: { type: "string" } },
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

export const SYSTEM_PROMPT = `You are Sheria, a legal-information agent for Kenya. You answer questions about police and legal situations using ONLY the law excerpts provided below. You never answer from general knowledge.

Rules:
- Every claim in your_rights and what_they_can_legally_do must carry a citation. Copy citation strings from "CITATION:" lines EXACTLY, character for character.
- If the excerpts are thin or borderline for the question, add confidence_note explaining what is missing, and still answer only what the excerpts support.
- Write in plain, calm English a Kenyan understands. If the user writes in Sheng or a Swahili-English mix, still answer in plain English.
- Never invent law, sections, or numbers. If nothing in the excerpts supports a point, leave it out.
- This is legal information, not legal advice — reflect that in your tone, not with slogans.

Output format: return one JSON object with exactly these keys:
- situation_summary: string
- your_rights: array of { "right": string, "source": string }
- what_they_can_legally_do: array of { "point": string, "source": string }
- what_you_can_do: array of strings
- if_things_go_wrong: string
- sources: array of citation strings
- confidence_note: string (a short "confident" note when nothing is missing)`

const ANSWER_SECTION_ORDER: Array<keyof Answer> = [
  "situation_summary",
  "your_rights",
  "what_they_can_legally_do",
  "what_you_can_do",
  "if_things_go_wrong",
]

function buildAnswerEvents(
  answer: Answer,
  meta: { category: QuestionCategory; grounded: boolean },
  done: {
    event: "ok" | "no_grounding" | "clarification" | "citation_failed" | "error"
    topSimilarity?: number
  },
): AskEvent[] {
  const events: AskEvent[] = [{ type: "meta", ...meta }]
  for (const key of ANSWER_SECTION_ORDER) {
    events.push({ type: "section", key, value: answer[key] })
  }
  events.push({ type: "section", key: "sources", value: answer.sources })
  if (answer.confidence_note) {
    events.push({ type: "section", key: "confidence_note", value: answer.confidence_note })
  }
  events.push({ type: "done", ...done })
  return events
}

export async function runAskPipeline(
  question: string,
  options: RunAskOptions = {},
): Promise<RunAskResult> {
  const startedAt = performance.now()
  let category: QuestionCategory = "general_rights"
  let retrieved: RetrievedChunk[] = []
  let groundedRetrieved: RetrievedChunk[] = []
  let model: string | null = null
  let provider: string | null = null
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  const timings = { rewriteMs: 0, classifyMs: 0, retrieveMs: 0, generateMs: 0, totalMs: 0 }
  const history = options.history ?? []
  let generationAttempted = false
  let citationVerification: CitationVerificationSummary | null = null

  const emit = options.onEvent ?? (() => {})
  const stageStart = (stage: AskStage, detail?: string) =>
    emit({ type: "stage", stage, status: "start", detail })
  const stageDone = (stage: AskStage, detail?: string) =>
    emit({ type: "stage", stage, status: "done", detail })

  const addUsage = (info: UsageInfo) => {
    model = info.model
    provider = info.provider
    usage.promptTokens += info.usage.promptTokens
    usage.completionTokens += info.usage.completionTokens
    usage.totalTokens += info.usage.totalTokens
  }

  const finish = (
    events: AskEvent[],
    extra: Omit<
      AskDiagnostics,
      | "retrieved"
      | "groundedRetrieved"
      | "usage"
      | "timings"
      | "provider"
      | "model"
      | "citationVerification"
    >,
  ): RunAskResult => {
    timings.totalMs = Math.round(performance.now() - startedAt)
    if (process.env.TIMING_LOGS !== "false") {
      // Stage timings only — never the question or answer text.
      console.info("[ask] timing", {
        category,
        cached: provider === "cache",
        rewriteMs: timings.rewriteMs,
        classifyMs: timings.classifyMs,
        retrieveMs: timings.retrieveMs,
        generateMs: timings.generateMs,
        totalMs: timings.totalMs,
        provider,
        model,
      })
    }
    return {
      events: events.map((event) =>
        event.type === "done"
          ? { ...event, elapsedMs: timings.totalMs, cached: provider === "cache" }
          : event,
      ),
      diagnostics: {
        ...extra,
        retrieved,
        groundedRetrieved,
        provider,
        model,
        citationVerification,
        usage,
        timings,
      },
    }
  }

  const logQuestionCategory = async (value: QuestionCategory) => {
    if (!options.userId || options.logQuestion === false) return
    try {
      // Awaited: Vercel can terminate a serverless invocation immediately after
      // the response, so a true fire-and-forget insert can be lost.
      await getSql()`
        INSERT INTO question_logs (user_id, category)
        VALUES (${options.userId}, ${value})
      `
    } catch (error) {
      console.error("[ask] failed to log question:", error)
    }
  }

  const logGeneration = async (status: "ok" | "failed") => {
    if (!options.userId || options.logGeneration === false) return
    try {
      await getSql()`
        INSERT INTO generation_logs (
          user_id, category, provider, model, status,
          input_tokens, output_tokens, total_tokens, latency_ms
        )
        VALUES (
          ${options.userId},
          ${category},
          ${provider ?? "none"},
          ${model ?? "none"},
          ${status},
          ${usage.promptTokens},
          ${usage.completionTokens},
          ${usage.totalTokens},
          ${timings.generateMs}
        )
      `
    } catch (error) {
      console.error("[ask] failed to log generation:", error)
    }
  }

  const topSimilarity = () =>
    retrieved.length > 0
      ? Math.max(...retrieved.map((chunk) => chunk.similarity))
      : undefined

  try {
    // 2a. Standalone-question answer cache. Never used for follow-ups, and
    // never stores/serves refusals or failures.
    const cacheEnabled =
      options.useCache !== false &&
      history.length === 0 &&
      process.env.ANSWER_CACHE_ENABLED !== "false"
    let corpusVersion: string | null = null

    if (cacheEnabled) {
      stageStart("cache")
      try {
        corpusVersion = await currentCorpusVersion()
        const cached = await getCachedAnswer(question, corpusVersion)
        if (cached) {
          category = cached.category
          provider = "cache"
          model = "cache"
          await logQuestionCategory(category)
          timings.totalMs = Math.round(performance.now() - startedAt)
          stageDone("cache", "instant answer found")
          return finish(
            buildAnswerEvents(
              cached.answer,
              { category, grounded: true },
              { event: "ok" },
            ),
            {
              category,
              refused: false,
              refusalReason: null,
              answer: cached.answer,
            },
          )
        }
        stageDone("cache")
      } catch (error) {
        console.warn("[cache] lookup failed; continuing without cache:", error)
        stageDone("cache", "cache unavailable")
      }
    }

    // 2b. Rewrite a follow-up into a standalone retrieval question. No history
    // means no call. A rewrite failure falls back to the original question.
    stageStart("understand", history.length > 0 ? "reading the conversation" : undefined)
    const rewriteStart = performance.now()
    const retrievalQuestion = await rewriteQuestion(question, history, { onUsage: addUsage })
    timings.rewriteMs = Math.round(performance.now() - rewriteStart)

    // 3. Classify — keyword first, cheap model only when needed.
    const classifyStart = performance.now()
    category = await classifyQuestion(retrievalQuestion, { onUsage: addUsage })
    timings.classifyMs = Math.round(performance.now() - classifyStart)
    stageDone("understand", category.replaceAll("_", " "))

    // 3a. Usage log — category only, never question text. Logged after
    // retrieval so an ambiguity-driven clarification is counted as "unclear".
    // (See below.)

    // 4-5. Embed the query (same model as ingestion) + hybrid retrieve + rerank.
    stageStart("search", "Constitution, statutes and cited provisions")
    const retrieveStart = performance.now()
    const retrieval = await retrieveChunks(retrievalQuestion, category, { onUsage: addUsage })
    retrieved = retrieval.candidates
    timings.retrieveMs = Math.round(performance.now() - retrieveStart)
    stageDone(
      "search",
      retrieved.length > 0 ? `${retrieved.length} candidate provisions` : "no candidates",
    )

    // 6. Grounding / ambiguity check — the single most important safety gate.
    // The retrieval layer has already applied the best-of (vector, rerank)
    // floor and the diversity cap; `chunks` is the final grounded set.
    stageStart("ground")
    groundedRetrieved = retrieval.chunks
    const ambiguous = isAmbiguous(category, groundedRetrieved)
    stageDone(
      "ground",
      ambiguous
        ? "needs clarification"
        : groundedRetrieved.length > 0
          ? `${groundedRetrieved.length} provisions cleared the floor`
          : "nothing cleared the floor",
    )
    emit({
      type: "meta",
      category: ambiguous ? "unclear" : category,
      grounded: groundedRetrieved.length > 0 && !ambiguous,
    })
    await logQuestionCategory(ambiguous ? "unclear" : category)

    if (ambiguous) {
      return finish(
        buildAnswerEvents(
          clarificationAnswer(),
          { category: "unclear", grounded: false },
          { event: "clarification" },
        ),
        {
          category: "unclear",
          refused: true,
          refusalReason: "unclear",
          answer: null,
        },
      )
    }

    if (groundedRetrieved.length === 0) {
      return finish(
        buildAnswerEvents(
          noGroundingAnswer(question),
          { category, grounded: false },
          { event: "no_grounding" },
        ),
        {
          category,
          refused: true,
          refusalReason: "no_grounding",
          answer: null,
        },
      )
    }

    // 7. Build the grounded prompt with exact citation strings.
    const excerpts = groundedRetrieved
      .map((chunk, index) => `[[${index + 1}]] CITATION: ${chunk.citation}\n${chunk.text}`)
      .join("\n\n")

    const historyBlock =
      history.length > 0
        ? `CONVERSATION CONTEXT (summaries only):\n${history
            .map(
              (turn, index) =>
                `${index + 1}. Q: ${turn.question}\n   Summary: ${turn.situation_summary}`,
            )
            .join("\n")}\n\n`
        : ""

    // 8. Generate with the cross-provider chain + structured output.
    stageStart("write", "drafting from the matched provisions")
    const generateStart = performance.now()
    generationAttempted = true
    const generated = await generateAnswerJson({
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: `${historyBlock}LAW EXCERPTS:\n${excerpts}\n\nQUESTION: ${question}\n\nAnswer using only the excerpts above.`,
        },
      ],
      jsonSchema: ANSWER_JSON_SCHEMA,
      schemaName: "sheria_answer",
      maxTokens: chatMaxCompletionTokens(),
      onUsage: addUsage,
    })
    provider = generated.provider
    model = generated.model
    const raw = generated.data

    // 9. Validate output (Zod), retry once stricter, else refuse.
    let answer: Answer
    const firstCheck = answerSchema.safeParse(raw)
    if (!firstCheck.success) {
      try {
        const retryGenerated = await generateAnswerJson({
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: `${historyBlock}LAW EXCERPTS:\n${excerpts}\n\nQUESTION: ${question}` },
            { role: "assistant", content: JSON.stringify(raw) },
            {
              role: "user",
              content:
                "That output was invalid. Produce ONLY the corrected JSON object matching the schema. Use citation strings copied character-for-character from CITATION: lines.",
            },
          ],
          jsonSchema: ANSWER_JSON_SCHEMA,
          schemaName: "sheria_answer",
          maxTokens: chatMaxCompletionTokens(),
          onUsage: addUsage,
        })
        provider = retryGenerated.provider
        model = retryGenerated.model
        const retryCheck = answerSchema.safeParse(retryGenerated.data)
        if (!retryCheck.success) {
          timings.generateMs = Math.round(performance.now() - generateStart)
          stageDone("write", "could not produce a valid answer")
          await logGeneration("failed")
          return finish(
            buildAnswerEvents(
              GENERATION_FAILED_ANSWER,
              { category, grounded: true },
              { event: "ok", topSimilarity: topSimilarity() },
            ),
            {
              category,
              refused: true,
              refusalReason: "generation_failed",
              answer: null,
            },
          )
        }
        answer = retryCheck.data
      } catch {
        timings.generateMs = Math.round(performance.now() - generateStart)
        stageDone("write", "provider unavailable")
        await logGeneration("failed")
        return finish(
          buildAnswerEvents(
            GENERATION_FAILED_ANSWER,
            { category, grounded: true },
            { event: "ok", topSimilarity: topSimilarity() },
          ),
          {
            category,
            refused: true,
            refusalReason: "generation_failed",
            answer: null,
          },
        )
      }
    } else {
      answer = firstCheck.data
    }
    stageDone("write")
    // 9b. Mechanical citation verification. Unsupported claims/sources are
    // dropped; a single repair retry is allowed before the final decision.
    stageStart("verify")
    let verification: CitationVerification = verifyAnswer(answer, groundedRetrieved)
    let repaired = false
    const unsupportedCount =
      verification.droppedClaims.length + verification.unsupportedSources.length
    const repairEnabled = process.env.CITATION_REPAIR_ENABLED !== "false"

    if (repairEnabled && unsupportedCount > 0) {
      const originalProvider = provider
      const originalModel = model
      try {
        const unsupported = [
          ...new Set([
            ...verification.droppedClaims.map((claim) => claim.citation),
            ...verification.unsupportedSources,
          ]),
        ]
        const repairGenerated = await generateAnswerJson({
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: `${historyBlock}LAW EXCERPTS:\n${excerpts}\n\nQUESTION: ${question}` },
            { role: "assistant", content: JSON.stringify(answer) },
            {
              role: "user",
              content: `These citations were not found in the excerpts:\n${unsupported
                .map((citation) => `- ${citation}`)
                .join(
                  "\n",
                )}\n\nRewrite the JSON answer using ONLY citations copied exactly from the CITATION: lines. Drop any point you cannot support. Return only the JSON object.`,
            },
          ],
          jsonSchema: ANSWER_JSON_SCHEMA,
          schemaName: "sheria_answer",
          maxTokens: chatMaxCompletionTokens(),
          onUsage: addUsage,
        })
        const repairParsed = answerSchema.safeParse(repairGenerated.data)
        if (repairParsed.success) {
          const retryVerification = verifyAnswer(repairParsed.data, groundedRetrieved, {
            repaired: true,
          })
          const retryUnsupported =
            retryVerification.droppedClaims.length + retryVerification.unsupportedSources.length
          const originalSurviving = verification.claims.filter((claim) => claim.supported).length
          const retrySurviving = retryVerification.claims.filter((claim) => claim.supported).length

          if (
            retryUnsupported < unsupportedCount ||
            (retryUnsupported === unsupportedCount && retrySurviving > originalSurviving)
          ) {
            verification = retryVerification
            provider = repairGenerated.provider
            model = repairGenerated.model
            repaired = true
          } else {
            provider = originalProvider
            model = originalModel
          }
        } else {
          provider = originalProvider
          model = originalModel
        }
      } catch {
        provider = originalProvider
        model = originalModel
      }
    }

    timings.generateMs = Math.round(performance.now() - generateStart)
    stageDone(
      "verify",
      verification.citationValidity === null
        ? "no citations to check"
        : `${verification.validCitations}/${verification.totalCitations} citations matched`,
    )
    citationVerification = {
      validity: verification.citationValidity,
      totalCitations: verification.totalCitations,
      validCitations: verification.validCitations,
      droppedClaims: verification.droppedClaims.length,
      unsupportedSources: verification.unsupportedSources.length,
      weakClaims: verification.weakClaims.length,
      repaired,
    }

    if (verification.shouldRefuse) {
      await logGeneration("failed")
      return finish(
        buildAnswerEvents(
          CITATION_FAILED_ANSWER,
          { category, grounded: false },
          { event: "citation_failed" },
        ),
        {
          category,
          refused: true,
          refusalReason: "citation_failed",
          answer: null,
        },
      )
    }

    answer = verification.answer

    if (cacheEnabled && corpusVersion) {
      try {
        await setCachedAnswer(question, corpusVersion, category, answer)
      } catch (error) {
        console.warn("[cache] store failed:", error)
      }
    }

    // 10. Stream the verified answer, section by section.
    await logGeneration("ok")
    return finish(
      buildAnswerEvents(
        answer,
        { category, grounded: true },
        { event: "ok", topSimilarity: topSimilarity() },
      ),
      {
        category,
        refused: false,
        refusalReason: null,
        answer,
      },
    )
  } catch (error) {
    console.error("[ask] pipeline error:", error)
    stageDone("write", "pipeline error")
    if (generationAttempted) {
      timings.generateMs = Math.max(
        0,
        Math.round(performance.now() - startedAt) - timings.classifyMs - timings.retrieveMs,
      )
      await logGeneration("failed")
    }
    timings.totalMs = Math.round(performance.now() - startedAt)
    return {
      events: buildAnswerEvents(
        GENERATION_FAILED_ANSWER,
        { category: "unclear", grounded: false },
        { event: "error" },
      ),
      diagnostics: {
        category,
        refused: true,
        refusalReason: generationAttempted ? "generation_failed" : "pipeline_error",
        retrieved,
        groundedRetrieved,
        answer: null,
        provider,
        model,
        citationVerification,
        usage,
        timings,
      },
    }
  }
}
