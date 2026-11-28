/**
 * Embeddings via Gemini API free tier (gemini-embedding-001 → 768-dim output via
 * output_dimensionality). Totally free; the law corpus is public data, but the
 * user's question is also embedded here — that's why this is free, quality, and
 * why env-configurable so a swap never touches app code (Blueprint 4.2 rule).
 *
 * Retries: 429/5xx are retried with the provider's Retry-After/retryDelay when
 * available, otherwise capped exponential backoff. Long advertised waits are
 * treated as fatal so a bulk ingest cannot hang indefinitely.
 */

import {
  exponentialBackoffMs,
  parseRetryAfterMs,
  parseRetryDelayFromBody,
  sleep,
} from "@/lib/retry"

const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"

export const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL ?? "gemini-embedding-001"
export const EMBEDDING_DIM = Number(process.env.EMBEDDING_DIM ?? 768)
/** Gemini allows up to 100 texts per batchEmbedContents call. */
export const EMBEDDING_BATCH_SIZE = Number(process.env.EMBEDDING_BATCH_SIZE ?? 100)

const EMBEDDING_MAX_RETRIES = Number(process.env.EMBEDDING_MAX_RETRIES ?? 4)
const EMBEDDING_RETRY_BASE_MS = Number(process.env.EMBEDDING_RETRY_BASE_MS ?? 1_000)
const EMBEDDING_MAX_RETRY_WAIT_MS = Number(process.env.EMBEDDING_MAX_RETRY_WAIT_MS ?? 30_000)

type TaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY" | "CLASSIFICATION"

function requireKey(): string {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new Error("GEMINI_API_KEY is not set (free key: aistudio.google.com/apikey)")
  return key
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

async function requestEmbeddings(
  items: { text: string; taskType: TaskType }[],
): Promise<number[][]> {
  const key = requireKey()
  const body = {
    requests: items.map((item) => ({
      model: `models/${EMBEDDING_MODEL}`,
      content: { parts: [{ text: item.text }] },
      taskType: item.taskType,
      outputDimensionality: EMBEDDING_DIM,
    })),
  }

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(
      `${GEMINI_BASE_URL}/models/${EMBEDDING_MODEL}:batchEmbedContents?key=${key}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    )

    if (!res.ok) {
      const text = await res.text()
      const retryable = isRetryableStatus(res.status)

      if (!retryable || attempt >= EMBEDDING_MAX_RETRIES) {
        throw new Error(`Gemini embeddings → ${res.status}: ${text.slice(0, 300)}`)
      }

      const advertised =
        parseRetryAfterMs(res.headers.get("retry-after")) ??
        parseRetryDelayFromBody(text)

      if (advertised !== null && advertised > EMBEDDING_MAX_RETRY_WAIT_MS) {
        throw new Error(
          `Gemini embeddings → ${res.status}: provider asked to wait ${advertised}ms, above EMBEDDING_MAX_RETRY_WAIT_MS=${EMBEDDING_MAX_RETRY_WAIT_MS}`,
        )
      }

      const waitMs =
        advertised ??
        exponentialBackoffMs(attempt, EMBEDDING_RETRY_BASE_MS, EMBEDDING_MAX_RETRY_WAIT_MS)

      console.warn(
        `[embedding] ${res.status} — retrying in ${waitMs}ms (attempt ${attempt + 1}/${EMBEDDING_MAX_RETRIES})`,
      )
      await sleep(waitMs)
      continue
    }

    const data = (await res.json()) as { embeddings?: Array<{ values?: number[] }> }
    const embeddings = data.embeddings?.map((entry) => entry.values ?? [])
    if (!embeddings || embeddings.length !== items.length) {
      throw new Error(
        `Gemini embeddings: expected ${items.length}, got ${embeddings?.length ?? 0}`,
      )
    }
    return embeddings
  }
}

/** Embed corpus chunks at ingest time. Gemini allows 100 texts per batch call. */
export async function embedDocumentChunks(texts: string[]): Promise<number[][]> {
  const out: number[][] = []
  for (let i = 0; i < texts.length; i += EMBEDDING_BATCH_SIZE) {
    const slice = texts.slice(i, i + EMBEDDING_BATCH_SIZE)
    out.push(
      ...(await requestEmbeddings(
        slice.map((text) => ({ text, taskType: "RETRIEVAL_DOCUMENT" as const })),
      )),
    )
  }
  return out
}

/** Embed a live user question (same model, retrieval-oriented task type). */
export async function embedQuery(text: string): Promise<number[]> {
  const [embedding] = await requestEmbeddings([{ text, taskType: "RETRIEVAL_QUERY" }])
  return embedding
}
