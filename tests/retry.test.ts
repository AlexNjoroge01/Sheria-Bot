import { test } from "node:test"
import assert from "node:assert/strict"
import {
  exponentialBackoffMs,
  parseRetryAfterMs,
  parseRetryDelayFromBody,
} from "@/lib/retry"

test("parseRetryAfterMs accepts seconds", () => {
  assert.equal(parseRetryAfterMs("2"), 2000)
  assert.equal(parseRetryAfterMs("1.5"), 1500)
  assert.equal(parseRetryAfterMs(" 0 "), 0)
})

test("parseRetryAfterMs accepts an HTTP date", () => {
  const now = Date.parse("2026-11-28T12:00:00Z")
  assert.equal(
    parseRetryAfterMs(new Date(now + 5000).toUTCString(), now),
    5000,
  )
})

test("parseRetryAfterMs rejects absent/invalid values", () => {
  assert.equal(parseRetryAfterMs(null), null)
  assert.equal(parseRetryAfterMs(""), null)
  assert.equal(parseRetryAfterMs("not-a-date"), null)
})

test("parseRetryDelayFromBody reads Google's retryDelay", () => {
  const body = JSON.stringify({
    error: {
      code: 429,
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "12s" }],
    },
  })
  assert.equal(parseRetryDelayFromBody(body), 12000)
  assert.equal(parseRetryDelayFromBody("no delay here"), null)
})

test("exponentialBackoffMs doubles and caps", () => {
  assert.equal(exponentialBackoffMs(0, 1000, 30000), 1000)
  assert.equal(exponentialBackoffMs(1, 1000, 30000), 2000)
  assert.equal(exponentialBackoffMs(3, 1000, 30000), 8000)
  assert.equal(exponentialBackoffMs(10, 1000, 30000), 30000)
})
