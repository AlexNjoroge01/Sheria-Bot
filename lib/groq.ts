/**
 * Groq client (OpenAI-compatible) — Blueprint Section 4.
 * Models are env-configured, never hard-coded inline; every generation call
 * passes a fallback chain so a rate-limited/withdrawn model falls through.
 *
 * Deterministic, structured answers for a legal tool: temperature 0.1.
 *
 * Free-tier reality (Blueprint global rules): gpt-oss-120b is roughly
 * 30 req/min, 1K req/day, 8K tokens/min on the free plan. The token-per-minute
 * cap is binding, so a 429 is retried once only when the provider tells us the
 * wait is short (retry-after / x-ratelimit-reset-*), then the chain falls
 * through. We never tight-loop.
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

export type TokenUsage = {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export type UsageInfo = {
  model: string
  provider: "groq" | "gemini" | "openrouter"
  usage: TokenUsage
}

export type JsonSchemaRequest = {
  messages: ChatMessage[]
  /** JSON Schema for `response_format: json_schema` (strict structured output). */
  jsonSchema: Record<string, unknown>
  schemaName: string
  maxTokens?: number
  /** Model chain override (used by the cheap classifier). */
  chainOverride?: string[]
  /** Called once per successful (HTTP 200) model response, before validation. */
  onUsage?: (info: UsageInfo) => void
}

export type PlainRequest = {
  messages: ChatMessage[]
  maxTokens?: number
  temperature?: number
  /** Fallback order override (defaults to env chain). */
  models?: string[]
}

/** Max 429 wait we are willing to absorb inline before falling through. */
const MAX_RETRY_WAIT_MS = Number(process.env.GROQ_MAX_RETRY_WAIT_MS ?? 15_000)

/** Default output cap; Phase 4 lowers this via CHAT_MAX_COMPLETION_TOKENS. */
export function chatMaxCompletionTokens(): number {
  return Number(process.env.CHAT_MAX_COMPLETION_TOKENS ?? 1_200)
}

/** gpt-oss models accept a low reasoning effort to preserve the output budget. */
export function chatReasoningEffort(): string | null {
  return process.env.CHAT_REASONING_EFFORT ?? "low"
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Parses "1.5s", "2m3.4s", "150ms", or a bare number of seconds. */
export function parseGroqDuration(raw: string | null): number | null {
  if (!raw) return null
  const value = raw.trim()
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000
  const ms = value.match(/^(\d+(?:\.\d+)?)ms$/)
  if (ms) return Number(ms[1])
  const duration = value.match(/^(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/)
  if (!duration || (!duration[1] && !duration[2])) return null
  return (Number(duration[1] ?? 0) * 60 + Number(duration[2] ?? 0)) * 1000
}

/** Chooses the provider-advertised wait, preferring Retry-After. */
function retryDelayMs(response: Response): number | null {
  const retryAfter = response.headers.get("retry-after")
  if (retryAfter) {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  }
  for (const header of ["x-ratelimit-reset-tokens", "x-ratelimit-reset-requests"]) {
    const parsed = parseGroqDuration(response.headers.get(header))
    if (parsed !== null) return parsed
  }
  return null
}

function readUsage(data: {
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
}): TokenUsage {
  return {
    promptTokens: data.usage?.prompt_tokens ?? 0,
    completionTokens: data.usage?.completion_tokens ?? 0,
    totalTokens: data.usage?.total_tokens ?? 0,
  }
}

/**
 * Non-streaming chat with strict JSON structured output.
 * Groq supports json_schema on gpt-oss models. A 429 with a short advertised
 * wait is retried once on the same model; otherwise the chain advances.
 */
export async function groqChatJson(request: JsonSchemaRequest): Promise<Record<string, unknown>> {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) throw new Error("GROQ_API_KEY is not set")

  let lastError: unknown
  for (const model of request.chainOverride ?? chatModelChain()) {
    for (let attempt = 0; attempt <= 1; attempt++) {
      const body: Record<string, unknown> = {
        model,
        messages: request.messages,
        temperature: 0.1,
        max_completion_tokens: request.maxTokens ?? chatMaxCompletionTokens(),
        response_format: {
          type: "json_schema",
          json_schema: {
            name: request.schemaName,
            strict: true,
            schema: request.jsonSchema,
          },
        },
      }
      if (model.includes("gpt-oss")) {
        const effort = chatReasoningEffort()
        if (effort) body.reasoning_effort = effort
      }
      try {
        const res = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
        })

        if (res.status === 429 && attempt === 0) {
          const waitMs = retryDelayMs(res)
          if (waitMs !== null && waitMs <= MAX_RETRY_WAIT_MS) {
            console.warn(`[groq] ${model} 429 — waiting ${Math.round(waitMs)}ms then retrying once`)
            await sleep(waitMs + 250)
            continue
          }
          const text = await res.text()
          lastError = new Error(`Groq ${model} → 429 (wait ${waitMs ?? "unknown"}ms): ${text.slice(0, 200)}`)
          break
        }

        if (!res.ok) {
          const text = await res.text()
          lastError = new Error(`Groq ${model} → ${res.status}: ${text.slice(0, 300)}`)
          break // 4xx/5xx on this model → next in chain
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
        }
        request.onUsage?.({ model, provider: "groq", usage: readUsage(data) })

        const content = data.choices?.[0]?.message?.content
        if (!content) {
          lastError = new Error(`Groq ${model} returned empty content`)
          break
        }
        return JSON.parse(content) as Record<string, unknown>
      } catch (error) {
        lastError = error
        break
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("All Groq models failed")
}

/** Plain-text chat (kept for small non-structured uses). */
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
          max_completion_tokens: request.maxTokens ?? chatMaxCompletionTokens(),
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
