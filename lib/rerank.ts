import { classifierModel, groqChatJson, type UsageInfo } from "@/lib/groq"
import type { RetrievedChunk } from "@/lib/retrieval"

/**
 * Provider-agnostic reranker (Blueprint Phase 3).
 *
 * RERANK_PROVIDER:
 *   jina   — Jina Reranker API (default; free key: 10M tokens, 100 RPM/100K TPM)
 *   cohere — Cohere Rerank (trial: 1,000 calls/month, 10 RPM)
 *   llm    — cheap Groq classifier model scoring passages 0–1 (token-costly)
 *   none   — skip reranking, preserve RRF order
 *
 * Any provider error/timeout/missing key logs a throttled warning and falls
 * back to the incoming RRF order. The pipeline's grounding gate then uses
 * vector similarity only, so a reranker outage never breaks an answer.
 */

export type RerankProvider = "jina" | "cohere" | "llm" | "none"

export function rerankProvider(): RerankProvider {
  const raw = (process.env.RERANK_PROVIDER ?? "jina").toLowerCase()
  if (raw === "jina" || raw === "cohere" || raw === "llm" || raw === "none") return raw
  return "none"
}

const RERANK_TIMEOUT_MS = Number(process.env.RERANK_TIMEOUT_MS ?? 8_000)
const JINA_MODEL = process.env.JINA_RERANK_MODEL ?? "jina-reranker-v3.5"
const COHERE_MODEL = process.env.COHERE_RERANK_MODEL ?? "rerank-v3.5"
const LLM_MAX_TOKENS = Number(process.env.RERANK_LLM_MAX_TOKENS ?? 800)
const MAX_DOCUMENT_CHARS = 4_000

let lastWarningAt = 0

function warnThrottled(message: string): void {
  const now = Date.now()
  if (now - lastWarningAt < 60_000) return
  lastWarningAt = now
  console.warn(message)
}

function clampScore(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(number)) return null
  return Math.min(1, Math.max(0, number))
}

function documentsFor(chunks: RetrievedChunk[]): string[] {
  return chunks.map((chunk) =>
    `${chunk.citation}\n${chunk.text}`.slice(0, MAX_DOCUMENT_CHARS),
  )
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    if (!response.ok) {
      const body = await response.text()
      throw new Error(`${response.status}: ${body.slice(0, 200)}`)
    }
    return (await response.json()) as unknown
  } finally {
    clearTimeout(timer)
  }
}

type ProviderResult = { index: number; score: number }

function parseResults(payload: unknown): ProviderResult[] {
  if (!payload || typeof payload !== "object") return []
  const results = (payload as { results?: unknown }).results
  if (!Array.isArray(results)) return []

  const parsed: ProviderResult[] = []
  for (const entry of results) {
    if (!entry || typeof entry !== "object") continue
    const index = Number((entry as { index?: unknown }).index)
    const score = clampScore((entry as { relevance_score?: unknown }).relevance_score)
    if (Number.isInteger(index) && score !== null) parsed.push({ index, score })
  }
  return parsed
}

async function rerankWithJina(query: string, chunks: RetrievedChunk[]): Promise<ProviderResult[]> {
  const key = process.env.JINA_API_KEY
  if (!key) throw new Error("JINA_API_KEY is not set")

  const payload = await fetchJsonWithTimeout(
    "https://api.jina.ai/v1/rerank",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: JINA_MODEL,
        query,
        documents: documentsFor(chunks),
        top_n: chunks.length,
        return_documents: false,
      }),
    },
    RERANK_TIMEOUT_MS,
  )
  return parseResults(payload)
}

async function rerankWithCohere(query: string, chunks: RetrievedChunk[]): Promise<ProviderResult[]> {
  const key = process.env.COHERE_API_KEY
  if (!key) throw new Error("COHERE_API_KEY is not set")

  const payload = await fetchJsonWithTimeout(
    "https://api.cohere.com/v2/rerank",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: COHERE_MODEL,
        query,
        documents: documentsFor(chunks),
        top_n: chunks.length,
      }),
    },
    RERANK_TIMEOUT_MS,
  )
  return parseResults(payload)
}

async function rerankWithLlm(
  query: string,
  chunks: RetrievedChunk[],
  onUsage?: (info: UsageInfo) => void,
): Promise<ProviderResult[]> {
  const schema = {
    type: "object",
    properties: {
      scores: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "integer" },
            score: { type: "number" },
          },
          required: ["index", "score"],
          additionalProperties: false,
        },
      },
    },
    required: ["scores"],
    additionalProperties: false,
  }

  const passages = chunks
    .map(
      (chunk, index) =>
        `[${index}] CITATION: ${chunk.citation}\n${chunk.text.slice(0, 1_200)}`,
    )
    .join("\n\n")

  const result = await groqChatJson({
    messages: [
      {
        role: "system",
        content:
          "You score how directly a legal passage answers a user's question. " +
          "Return one score per passage index, from 0 (irrelevant) to 1 (directly answers). " +
          "Do not answer the question and do not invent law.",
      },
      {
        role: "user",
        content: `QUESTION: ${query}\n\nPASSAGES:\n${passages}\n\nScore every passage index.`,
      },
    ],
    jsonSchema: schema,
    schemaName: "rerank_scores",
    maxTokens: LLM_MAX_TOKENS,
    chainOverride: [classifierModel()],
    onUsage,
  })

  const scores = (result as { scores?: unknown }).scores
  if (!Array.isArray(scores)) return []

  const parsed: ProviderResult[] = []
  for (const entry of scores) {
    if (!entry || typeof entry !== "object") continue
    const index = Number((entry as { index?: unknown }).index)
    const score = clampScore((entry as { score?: unknown }).score)
    if (Number.isInteger(index) && score !== null) parsed.push({ index, score })
  }
  return parsed
}

function applyScores(
  chunks: RetrievedChunk[],
  results: ProviderResult[],
  topN: number,
): RetrievedChunk[] {
  if (results.length === 0) throw new Error("reranker returned no scores")

  const scores = new Map<number, number>()
  for (const result of results) {
    if (result.index >= 0 && result.index < chunks.length) {
      scores.set(result.index, result.score)
    }
  }

  const scored = chunks.map((chunk, index) => ({
    ...chunk,
    rerankScore: scores.get(index) ?? null,
  }))
  scored.sort(
    (a, b) =>
      (b.rerankScore ?? -1) - (a.rerankScore ?? -1) ||
      b.rrfScore - a.rrfScore ||
      b.similarity - a.similarity,
  )
  return scored.slice(0, topN)
}

/**
 * Reranks the fused candidates. Returns at most `topN` chunks, best first.
 * On any failure returns the input order unchanged (no rerank scores).
 */
export async function rerankChunks(
  query: string,
  chunks: RetrievedChunk[],
  topN: number,
  options?: { onUsage?: (info: UsageInfo) => void },
): Promise<RetrievedChunk[]> {
  if (chunks.length === 0) return []
  const provider = rerankProvider()
  if (provider === "none") return chunks.slice(0, topN)

  try {
    const results =
      provider === "jina"
        ? await rerankWithJina(query, chunks)
        : provider === "cohere"
          ? await rerankWithCohere(query, chunks)
          : await rerankWithLlm(query, chunks, options?.onUsage)

    return applyScores(chunks, results, topN)
  } catch (error) {
    warnThrottled(
      `[rerank] ${provider} unavailable — falling back to RRF order: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
    return chunks.slice(0, topN)
  }
}
