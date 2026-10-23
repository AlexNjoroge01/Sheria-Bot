/**
 * In-memory sliding-window rate limiter (Blueprint Section 8).
 * Layer 1: per-user (ties limits to the tester, gives visibility into who is
 * draining the shared OpenRouter→Groq quota). Layer 2: per-IP (covers shared
 * accounts / leaked invite codes). Single-instance is fine at v1 scale.
 */

type Bucket = Map<string, number[]>

const userMinute = new Map<string, number[]>() as Bucket
const userDay = new Map<string, number[]>() as Bucket
const ipMinute = new Map<string, number[]>() as Bucket
const ipDay = new Map<string, number[]>() as Bucket

const LIMITS = {
  userPerMinute: Number(process.env.RATE_USER_PER_MINUTE ?? 10),
  userPerDay: Number(process.env.RATE_USER_PER_DAY ?? 60),
  ipPerMinute: Number(process.env.RATE_IP_PER_MINUTE ?? 20),
  ipPerDay: Number(process.env.RATE_IP_PER_DAY ?? 150),
}

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * 60 * 1000

function hit(bucket: Bucket, key: string, windowMs: number, max: number): boolean {
  const now = Date.now()
  const timestamps = (bucket.get(key) ?? []).filter((t) => now - t < windowMs)
  if (timestamps.length >= max) {
    bucket.set(key, timestamps)
    return false
  }
  timestamps.push(now)
  // Periodic prune so maps don't grow unbounded.
  if (bucket.size > 5_000) {
    for (const [k, v] of bucket) {
      if (v.every((t) => now - t > windowMs)) bucket.delete(k)
    }
  }
  bucket.set(key, timestamps)
  return true
}

export function checkAskRateLimit(userId: string, ip: string): { ok: boolean; scope?: string } {
  if (!hit(userMinute, userId, MINUTE_MS, LIMITS.userPerMinute)) return { ok: false, scope: "minute" }
  if (!hit(userDay, userId, DAY_MS, LIMITS.userPerDay)) return { ok: false, scope: "daily" }
  if (!hit(ipMinute, ip, MINUTE_MS, LIMITS.ipPerMinute)) return { ok: false, scope: "minute" }
  if (!hit(ipDay, ip, DAY_MS, LIMITS.ipPerDay)) return { ok: false, scope: "daily" }
  return { ok: true }
}

/** Extracts a stable client IP from proxy headers with sensible defaults. */
export function clientIpFrom(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")
  if (forwarded) return forwarded.split(",")[0].trim()
  return headers.get("x-real-ip") ?? "unknown-ip"
}
