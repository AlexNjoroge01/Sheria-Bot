import {
  chatMaxCompletionTokens,
  chatModelChain,
  groqChatJson,
  type ChatMessage,
  type TokenUsage,
  type UsageInfo,
} from "@/lib/groq"
import {
  exponentialBackoffMs,
  parseRetryAfterMs,
  parseRetryDelayFromBody,
  sleep,
} from "@/lib/retry"

/**
 * Cross-provider generation (Blueprint Phase 4).
 *
 * Chain:
 *   1. Groq primary (strict json_schema)
 *   2. Groq fallbacks (strict json_schema)
 *   3. Gemini flash-lite (JSON response mode)
 *   4. OpenRouter ":free" model (JSON mode)
 *
 * Non-Groq providers use JSON mode and Zod validation in the pipeline. A
 * 429 with a short advertised wait is retried once for Gemini/OpenRouter;
 * a long wait throws and the chain falls through. Groq handles its own
 * retry/fallback inside lib/groq.ts.
 */

export type GenerationProvider = "groq" | "gemini" | "openrouter"

export type GenerationTarget = {
  provider: GenerationProvider
  model: string
}

export type GenerationRequest = {
  messages: ChatMessage[]
  jsonSchema: Record<string, unknown>
  schemaName: string
  maxTokens?: number
  onUsage?: (info: UsageInfo) => void
}

export type GenerationResult = {
  data: Record<string, unknown>
  provider: GenerationProvider
  model: string
}

const PROVIDER_MAX_RETRIES = Number(process.env.PROVIDER_MAX_RETRIES ?? 1)
const PROVIDER_MAX_RETRY_WAIT_MS = Number(process.env.PROVIDER_MAX_RETRY_WAIT_MS ?? 8_000)
const PROVIDER_TIMEOUT_MS = Number(process.env.PROVIDER_TIMEOUT_MS ?? 30_000)
const PROVIDER_RETRY_BASE_MS = Number(process.env.PROVIDER_RETRY_BASE_MS ?? 1_000)

export function generationChain(): GenerationTarget[] {
  const targets: GenerationTarget[] = []

  for (const model of chatModelChain()) {
    targets.push({ provider: "groq", model })
  }

  const geminiModel = process.env.GEMINI_CHAT_MODEL ?? "gemini-3.5-flash-lite"
  if (process.env.GEMINI_API_KEY && geminiModel) {
    targets.push({ provider: "gemini", model: geminiModel })
  }

  const openRouterModel =
    process.env.OPENROUTER_CHAT_MODEL ?? "meta-llama/llama-3.3-70b-instruct:free"
  if (process.env.OPENROUTER_API_KEY && openRouterModel) {
    targets.push({ provider: "openrouter", model: openRouterModel })
  }

  const seen = new Set<string>()
  return targets.filter((target) => {
    const key = `${target.provider}:${target.model}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function parseJsonObject(content: string): Record<string, unknown> {
  const trimmed = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
  const start = trimmed.indexOf("{")
  const end = trimmed.lastIndexOf("}")
  const candidate = start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed
  const parsed = JSON.parse(candidate) as unknown
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Provider did not return a JSON object")
  }
  return parsed as Record<string, unknown>
}

function readUsage(usage: {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
} | null | undefined): TokenUsage {
  return {
    promptTokens: usage?.prompt_tokens ?? 0,
    completionTokens: usage?.completion_tokens ?? 0,
    totalTokens: usage?.total_tokens ?? 0,
  }
}

async function requestJson(
  url: string,
  init: RequestInit,
  providerLabel: string,
): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS)
    try {
      const response = await fetch(url, { ...init, signal: controller.signal })
      if (response.ok) {
        return (await response.json()) as Record<string, unknown>
      }

      const body = await response.text()
      const retryable = response.status === 429 || response.status >= 500
      if (!retryable || attempt >= PROVIDER_MAX_RETRIES) {
        throw new Error(`${providerLabel} → ${response.status}: ${body.slice(0, 200)}`)
      }

      const advertised =
        parseRetryAfterMs(response.headers.get("retry-after")) ??
        parseRetryDelayFromBody(body)

      if (advertised !== null && advertised > PROVIDER_MAX_RETRY_WAIT_MS) {
        throw new Error(
          `${providerLabel} → ${response.status}: wait ${advertised}ms exceeds PROVIDER_MAX_RETRY_WAIT_MS`,
        )
      }

      const waitMs =
        advertised ??
        exponentialBackoffMs(attempt, PROVIDER_RETRY_BASE_MS, PROVIDER_MAX_RETRY_WAIT_MS)
      console.warn(`[generate] ${providerLabel} ${response.status} — retrying in ${waitMs}ms`)
      await sleep(waitMs)
    } finally {
      clearTimeout(timer)
    }
  }
}

async function generateWithGroq(
  target: GenerationTarget,
  request: GenerationRequest,
): Promise<GenerationResult> {
  let model = target.model
  const data = await groqChatJson({
    messages: request.messages,
    jsonSchema: request.jsonSchema,
    schemaName: request.schemaName,
    maxTokens: request.maxTokens,
    chainOverride: [target.model],
    onUsage: (info) => {
      model = info.model
      request.onUsage?.(info)
    },
  })
  return { data, provider: "groq", model }
}

/** Converts the JSON Schema to Gemini's responseSchema dialect. */
function toGeminiSchema(value: unknown): unknown {
  if (!value || typeof value !== "object") return value
  const source = value as Record<string, unknown>
  const result: Record<string, unknown> = {}

  if (typeof source.type === "string") result.type = source.type.toUpperCase()
  if (typeof source.description === "string") result.description = source.description
  if (Array.isArray(source.enum)) result.enum = source.enum
  if (typeof source.format === "string") result.format = source.format
  if (typeof source.maxItems === "number") result.maxItems = source.maxItems
  if (typeof source.minItems === "number") result.minItems = source.minItems
  if (source.items) result.items = toGeminiSchema(source.items)

  if (source.properties && typeof source.properties === "object") {
    result.properties = Object.fromEntries(
      Object.entries(source.properties as Record<string, unknown>).map(([key, child]) => [
        key,
        toGeminiSchema(child),
      ]),
    )
  }
  if (Array.isArray(source.required)) result.required = source.required

  return result
}

function geminiContents(messages: ChatMessage[]): {
  systemInstruction?: { parts: Array<{ text: string }> }
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>
} {  const system = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n")
  const contents = messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      role: message.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: message.content }],
    }))
  return {
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents,
  }
}

async function generateWithGemini(
  target: GenerationTarget,
  request: GenerationRequest,
): Promise<GenerationResult> {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new Error("GEMINI_API_KEY is not set")

  const payload = await requestJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${target.model}:generateContent?key=${key}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...geminiContents(request.messages),
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: toGeminiSchema(request.jsonSchema),
          maxOutputTokens:
            Number(process.env.GEMINI_MAX_OUTPUT_TOKENS ?? 0) ||
            request.maxTokens ||
            chatMaxCompletionTokens(),
          temperature: 0.1,
          ...(process.env.GEMINI_THINKING_LEVEL
            ? { thinkingConfig: { thinkingLevel: process.env.GEMINI_THINKING_LEVEL } }
            : {}),
        },
      }),
    },
    `gemini/${target.model}`,
  )

  const candidates = payload.candidates as
    | Array<{ content?: { parts?: Array<{ text?: string }> } }>
    | undefined
  const content = candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? ""
  if (!content) throw new Error("Gemini returned empty content")

  const metadata = payload.usageMetadata as
    | { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number }
    | undefined
  request.onUsage?.({
    provider: "gemini",
    model: target.model,
    usage: {
      promptTokens: metadata?.promptTokenCount ?? 0,
      completionTokens: metadata?.candidatesTokenCount ?? 0,
      totalTokens: metadata?.totalTokenCount ?? 0,
    },
  })

  return { data: parseJsonObject(content), provider: "gemini", model: target.model }
}

async function generateWithOpenRouter(
  target: GenerationTarget,
  request: GenerationRequest,
): Promise<GenerationResult> {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) throw new Error("OPENROUTER_API_KEY is not set")

  const url = "https://openrouter.ai/api/v1/chat/completions"
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${key}`,
  }
  const body: Record<string, unknown> = {
    model: target.model,
    messages: request.messages,
    temperature: 0.1,
    max_tokens: request.maxTokens ?? chatMaxCompletionTokens(),
    response_format: { type: "json_object" },
  }

  let payload: Record<string, unknown>
  try {
    payload = await requestJson(
      url,
      { method: "POST", headers, body: JSON.stringify(body) },
      `openrouter/${target.model}`,
    )
  } catch (error) {
    if (!String(error).includes("response_format")) throw error
    const fallbackBody = { ...body }
    delete fallbackBody.response_format
    payload = await requestJson(
      url,
      { method: "POST", headers, body: JSON.stringify(fallbackBody) },
      `openrouter/${target.model}`,
    )
  }

  const choices = payload.choices as
    | Array<{ message?: { content?: string } }>
    | undefined
  const content = choices?.[0]?.message?.content
  if (!content) throw new Error("OpenRouter returned empty content")

  request.onUsage?.({
    provider: "openrouter",
    model: target.model,
    usage: readUsage(
      payload.usage as
        | { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
        | undefined,
    ),
  })

  return { data: parseJsonObject(content), provider: "openrouter", model: target.model }
}

export async function generateAnswerJson(
  request: GenerationRequest,
): Promise<GenerationResult> {
  const targets = generationChain()
  let lastError: unknown

  for (const target of targets) {
    try {
      if (target.provider === "groq") return await generateWithGroq(target, request)
      if (target.provider === "gemini") return await generateWithGemini(target, request)
      return await generateWithOpenRouter(target, request)
    } catch (error) {
      lastError = error
      console.warn(
        `[generate] ${target.provider}/${target.model} failed — trying next provider`,
      )
    }
  }

  throw lastError instanceof Error ? lastError : new Error("All generation providers failed")
}
