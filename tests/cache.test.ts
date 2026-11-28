import { test } from "node:test"
import assert from "node:assert/strict"
import { cacheKey, normalizeCacheQuestion } from "@/lib/answer-cache"

test("normalizeCacheQuestion lowercases, collapses whitespace and strips trailing punctuation", () => {
  assert.equal(
    normalizeCacheQuestion("  Can Police Search My Car??  "),
    "can police search my car",
  )
  assert.equal(
    normalizeCacheQuestion("What   are my rights!"),
    "what are my rights",
  )
})

test("cacheKey ignores case/whitespace differences", () => {
  assert.equal(
    cacheKey("  Can Police Search My Car? ", "2026-10-23"),
    cacheKey("can police search my car", "2026-10-23"),
  )
})

test("cacheKey changes when the corpus version changes", () => {
  assert.notEqual(
    cacheKey("can police search my car", "2026-10-23"),
    cacheKey("can police search my car", "2026-11-28"),
  )
})
