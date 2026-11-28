import { test } from "node:test"
import assert from "node:assert/strict"
import {
  clientIpFrom,
  secondsUntilNextMinute,
  secondsUntilUtcMidnight,
} from "@/lib/rate-limiter"

test("secondsUntilNextMinute returns the remainder of the minute", () => {
  assert.equal(secondsUntilNextMinute(new Date("2026-11-28T12:00:30Z")), 30)
  assert.equal(secondsUntilNextMinute(new Date("2026-11-28T12:00:59Z")), 1)
  assert.equal(secondsUntilNextMinute(new Date("2026-11-28T12:00:00Z")), 60)
})

test("secondsUntilUtcMidnight returns the remainder of the day", () => {
  assert.equal(secondsUntilUtcMidnight(new Date("2026-11-28T23:59:30Z")), 30)
  assert.equal(secondsUntilUtcMidnight(new Date("2026-11-28T00:00:00Z")), 86_400)
})

test("clientIpFrom prefers the first forwarded address", () => {
  assert.equal(
    clientIpFrom(new Headers({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" })),
    "1.2.3.4",
  )
  assert.equal(clientIpFrom(new Headers({ "x-real-ip": "9.9.9.9" })), "9.9.9.9")
  assert.equal(clientIpFrom(new Headers()), "unknown-ip")
})
