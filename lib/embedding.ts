/**
 * Embeddings via Gemini API free tier (gemini-embedding-001 → 768-dim output via
 * output_dimensionality). Totally free; the law corpus is public data, but the
 * user's question is also embedded here — that's why this is free, quality, and
 * why env-configurable so a swap never touches app code (Blueprint 4.2 rule).
 */

const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"

export const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL ?? "gemini-embedding-001"
export const EMBEDDING_DIM = Number(process.env.EMBEDDING_DIM ?? 768)

type TaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY" | "CLASSIFICATION"

function requireKey(): string {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new Error("GEMINI_API_KEY is not set (free key: aistudio.google.com/apikey)")
  return key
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
    throw new Error(`Gemini embeddings → ${res.status}: ${text.slice(0, 300)}`)
  }
  const data = (await res.json()) as { embeddings?: Array<{ values?: number[] }> }
  const embeddings = data.embeddings?.map((e) => e.values ?? [])
  if (!embeddings || embeddings.length !== items.length) {
    throw new Error(`Gemini embeddings: expected ${items.length}, got ${embeddings?.length ?? 0}`)
  }
  return embeddings
}

/** Embed corpus chunks at ingest time. Gemini allows 100 texts per batch call. */
export async function embedDocumentChunks(texts: string[]): Promise<number[][]> {
  const out: number[][] = []
  for (let i = 0; i < texts.length; i += 100) {
    const slice = texts.slice(i, i + 100)
    out.push(...(await requestEmbeddings(slice.map((text) => ({ text, taskType: "RETRIEVAL_DOCUMENT" as const })))))
  }
  return out
}

/** Embed a live user question (same model, retrieval-oriented task type). */
export async function embedQuery(text: string): Promise<number[]> {
  const [embedding] = await requestEmbeddings([{ text, taskType: "RETRIEVAL_QUERY" }])
  return embedding
}
