import { getSql } from "@/lib/db"

/**
 * Postgres-backed rate limiting (Blueprint Phase 7).
 *
 * The old in-memory maps reset on every serverless instance, so they could not
 * protect the shared provider quota. This limiter stores one row per key and
 * window and increments atomically with INSERT ... ON CONFLICT.
 *
 * Keys:
 *   user:<id>:minute / :day
 *   ip:<ip>:minute / :day
 *   global:groq:requests:minute / :day
 *   global:groq:tokens:minute / :day
 *   global:gemini:requests:minute / :day
 *
 * Token counters reserve an estimated per-request budget before generation;
 * actual usage is still logged separately. The estimate is deliberately
 * conservative because the Groq TPM cap, not request count, is binding.
 */

type Window = "minute" | "day"

const LIMITS = {
  userPerMinute: Number(process.env.RATE_USER_PER_MINUTE ?? 10),
  userPerDay: Number(process.env.RATE_USER_PER_DAY ?? 60),
  ipPerMinute: Number(process.env.RATE_IP_PER_MINUTE ?? 20),
  ipPerDay: Number(process.env.RATE_IP_PER_DAY ?? 150),
  groqRequestsPerMinute: Number(process.env.GROQ_GLOBAL_REQUESTS_PER_MINUTE ?? 30),
  groqRequestsPerDay: Number(process.env.GROQ_GLOBAL_REQUESTS_PER_DAY ?? 1_000),
  groqTokensPerMinute: Number(process.env.GROQ_GLOBAL_TOKENS_PER_MINUTE ?? 8_000),
  groqTokensPerDay: Number(process.env.GROQ_GLOBAL_TOKENS_PER_DAY ?? 200_000),
  geminiRequestsPerMinute: Number(process.env.GEMINI_GLOBAL_REQUESTS_PER_MINUTE ?? 15),
  geminiRequestsPerDay: Number(process.env.GEMINI_GLOBAL_REQUESTS_PER_DAY ?? 500),
  estimatedTokensPerRequest: Number(process.env.GROQ_ESTIMATED_TOKENS_PER_REQUEST ?? 3_000),
}

export type RateLimitResult =
  | { ok: true }
  | {
      ok: false
      scope: "minute" | "daily"
      retryAfterSeconds: number
      message: string
    }

export function secondsUntilNextMinute(now = new Date()): number {
  return Math.max(1, 60 - now.getUTCSeconds())
}

export function secondsUntilUtcMidnight(now = new Date()): number {
  const tomorrow = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  )
  return Math.max(1, Math.ceil((tomorrow - now.getTime()) / 1000))
}

type Check = {
  key: string
  window: Window
  amount: number
  limit: number
  scope: "minute" | "daily"
  label: string
}

async function increment(key: string, window: Window, amount: number): Promise<number> {
  const sql = getSql()
  const rows =
    window === "minute"
      ? await sql`
          INSERT INTO rate_limits (key, window_start, count)
          VALUES (${key}, date_trunc('minute', now()), ${amount})
          ON CONFLICT (key, window_start)
          DO UPDATE SET count = rate_limits.count + ${amount}
          RETURNING count
        `
      : await sql`
          INSERT INTO rate_limits (key, window_start, count)
          VALUES (${key}, date_trunc('day', now()), ${amount})
          ON CONFLICT (key, window_start)
          DO UPDATE SET count = rate_limits.count + ${amount}
          RETURNING count
        `
  return Number(rows[0]?.count ?? amount)
}

function maybeCleanup(): void {
  if (Math.random() > 0.01) return
  void getSql()`
    DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'
  `.catch((error) => console.error("[rate-limit] cleanup failed:", error))
}

/**
 * Checks/increments all limits. Fails open only if the database itself is
 * unavailable; individual limit breaches return 429 metadata.
 */
export async function checkAskRateLimit(userId: string, ip: string): Promise<RateLimitResult> {
  const checks: Check[] = [
    {
      key: `user:${userId}:minute`,
      window: "minute",
      amount: 1,
      limit: LIMITS.userPerMinute,
      scope: "minute",
      label: "your per-minute limit",
    },
    {
      key: `user:${userId}:day`,
      window: "day",
      amount: 1,
      limit: LIMITS.userPerDay,
      scope: "daily",
      label: "your daily limit",
    },
    {
      key: `ip:${ip}:minute`,
      window: "minute",
      amount: 1,
      limit: LIMITS.ipPerMinute,
      scope: "minute",
      label: "this network's per-minute limit",
    },
    {
      key: `ip:${ip}:day`,
      window: "day",
      amount: 1,
      limit: LIMITS.ipPerDay,
      scope: "daily",
      label: "this network's daily limit",
    },
    {
      key: "global:groq:requests:minute",
      window: "minute",
      amount: 1,
      limit: LIMITS.groqRequestsPerMinute,
      scope: "minute",
      label: "the shared Groq per-minute request budget",
    },
    {
      key: "global:groq:requests:day",
      window: "day",
      amount: 1,
      limit: LIMITS.groqRequestsPerDay,
      scope: "daily",
      label: "the shared Groq daily request budget",
    },
    {
      key: "global:groq:tokens:minute",
      window: "minute",
      amount: LIMITS.estimatedTokensPerRequest,
      limit: LIMITS.groqTokensPerMinute,
      scope: "minute",
      label: "the shared Groq per-minute token budget",
    },
    {
      key: "global:groq:tokens:day",
      window: "day",
      amount: LIMITS.estimatedTokensPerRequest,
      limit: LIMITS.groqTokensPerDay,
      scope: "daily",
      label: "the shared Groq daily token budget",
    },
    {
      key: "global:gemini:requests:minute",
      window: "minute",
      amount: 1,
      limit: LIMITS.geminiRequestsPerMinute,
      scope: "minute",
      label: "the shared Gemini per-minute request budget",
    },
    {
      key: "global:gemini:requests:day",
      window: "day",
      amount: 1,
      limit: LIMITS.geminiRequestsPerDay,
      scope: "daily",
      label: "the shared Gemini daily request budget",
    },
  ]

  try {
    for (const check of checks) {
      if (check.limit <= 0) continue
      const count = await increment(check.key, check.window, check.amount)
      if (count > check.limit) {
        const retryAfterSeconds =
          check.window === "minute" ? secondsUntilNextMinute() : secondsUntilUtcMidnight()
        return {
          ok: false,
          scope: check.scope,
          retryAfterSeconds,
          message: `Rate limit reached for ${check.label}. Try again in ${retryAfterSeconds} seconds.`,
        }
      }
    }
  } catch (error) {
    // A rate-limit DB outage should not take down the whole app. The provider
    // clients still honor 429s, so failing open is the safer availability
    // tradeoff; log it for the operator.
    console.error("[rate-limit] falling open:", error)
    return { ok: true }
  }

  maybeCleanup()
  return { ok: true }
}

/** Extracts a stable client IP from proxy headers with sensible defaults. */
export function clientIpFrom(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")
  if (forwarded) return forwarded.split(",")[0].trim()
  return headers.get("x-real-ip") ?? "unknown-ip"
}
