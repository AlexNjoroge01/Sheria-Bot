/**
 * Groq client (OpenAI-compatible) — Blueprint Section 4.
 * Models are env-configured, never hard-coded inline; every generation call
 * passes a fallback chain so a rate-limited/withdrawn model falls through.
 *
 * Deterministic, structured answers for a legal tool: temperature 0.1.
 */

const GROQ_BASE_URL = "https://api.groq.com/openai/v1"

export function chatModelChain(): string[] {
  const primary = process.env.CHAT_MODEL_PRIMARY ?? "openai/gpt-oss-120b"
  const fallbacks = (process.env.CHAT_MODEL_FALLBACKS ?? "openai/gpt-oss-20b")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean)
  return [primary, ...fallbacks]
}

export function classifierModel(): string {
  return process.env.CLASSIFIER_MODEL ?? "openai/gpt-oss-20b"
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string }

export type JsonSchemaRequest = {
  messages: ChatMessage[]
  /** JSON Schema for `response_format: json_schema` (strict structured output). */
  jsonSchema: Record<string, unknown>
  schemaName: string
  maxTokens?: number
  /** Model chain override (used by the cheap classifier). */
  chainOverride?: string[]
}

export type PlainRequest = {
  messages: ChatMessage[]
  maxTokens?: number
  temperature?: number
  /** Fallback order override (defaults to env chain). */
  models?: string[]
  /** Force plain-text generation even on models that support json_schema. */
}

/**
 * Non-streaming chat with strict JSON structured output.
 * Groq supports json_schema on gpt-oss models — we use strict: true where
 * possible and validate with Zod afterwards regardless (Blueprint step 9).
 */
export async function groqChatJson(request: JsonSchemaRequest): Promise<Record<string, unknown>> {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) throw new Error("GROQ_API_KEY is not set")

  let lastError: unknown
  for (const model of request.chainOverride ?? chatModelChain()) {
    const body: Record<string, unknown> = {
      model,
      messages: request.messages,
      temperature: 0.1,
      max_completion_tokens: request.maxTokens ?? 3000,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: request.schemaName,
          strict: true,
          schema: request.jsonSchema,
        },
      },
    }
    try {
      const res = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const text = await res.text()
        lastError = new Error(`Groq ${model} → ${res.status}: ${text.slice(0, 300)}`)
        continue // 429 / model down / schema unsupported → next in chain
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>
      }
      const content = data.choices?.[0]?.message?.content
      if (!content) {
        lastError = new Error(`Groq ${model} returned empty content`)
        continue
      }
      return JSON.parse(content) as Record<string, unknown>
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error("All Groq models failed")
}

/** Plain-text chat (used for the classifier's small JSON-mode replies etc.). */
export async function groqChatText(request: PlainRequest): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) throw new Error("GROQ_API_KEY is not set")

  const models = request.models ?? chatModelChain()
  let lastError: unknown
  for (const model of models) {
    try {
      const res = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages: request.messages,
          temperature: request.temperature ?? 0.1,
          max_completion_tokens: request.maxTokens ?? 3000,
        }),
      })
      if (!res.ok) {
        const text = await res.text()
        lastError = new Error(`Groq ${model} → ${res.status}: ${text.slice(0, 300)}`)
        continue
      }
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
      const content = data.choices?.[0]?.message?.content
      if (typeof content !== "string") {
        lastError = new Error(`Groq ${model} returned empty content`)
        continue
      }
      return content
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error("All Groq models failed")
}
