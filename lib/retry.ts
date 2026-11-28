/**
 * Small retry helpers shared by provider clients.
 *
 * Gemini returns 429 with either a `Retry-After` header or a
 * `retryDelay: "12s"` entry inside the JSON error body. We honor both, and
 * use capped exponential backoff when neither is present. No tight loops.
 */

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Parses Retry-After as seconds or an HTTP date. Returns milliseconds. */
export function parseRetryAfterMs(value: string | null, now = Date.now()): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Number(trimmed) * 1000)
  }

  const timestamp = Date.parse(trimmed)
  if (!Number.isNaN(timestamp)) {
    return Math.max(0, timestamp - now)
  }

  return null
}

/** Parses Google API `"retryDelay": "12s"` from an error body. */
export function parseRetryDelayFromBody(body: string): number | null {
  const match = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i)
  if (!match) return null
  return Math.max(0, Number(match[1]) * 1000)
}

/** 1s, 2s, 4s, ... capped at maxMs. */
export function exponentialBackoffMs(attempt: number, baseMs: number, maxMs: number): number {
  const raw = baseMs * 2 ** Math.max(0, attempt)
  return Math.min(raw, maxMs)
}
