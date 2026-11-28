import { test } from "node:test"
import assert from "node:assert/strict"
import { buildRewriteMessages, rewriteQuestion } from "@/lib/rewrite"
import { askSchema } from "@/lib/validation"

const HISTORY = [
  {
    question: "The police stopped my car and searched it.",
    situation_summary: "You were stopped at a roadblock and your car was searched.",
  },
]

test("buildRewriteMessages includes only the question and situation summary", () => {
  const messages = buildRewriteMessages("What about at night?", HISTORY)
  assert.equal(messages.length, 2)
  assert.equal(messages[0].role, "system")
  assert.equal(messages[1].role, "user")
  assert.match(messages[1].content, /The police stopped my car/)
  assert.match(messages[1].content, /You were stopped at a roadblock/)
  assert.match(messages[1].content, /What about at night\?/)
  assert.match(messages[1].content, /Previous turns \(summaries only\)/)
})

test("rewriteQuestion short-circuits when there is no history", async () => {
  const result = await rewriteQuestion("Can police search my car?", [])
  assert.equal(result, "Can police search my car?")
})

test("rewriteQuestion falls back to the original follow-up when the model fails", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { message: "unauthorized" } }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch

  try {
    const result = await rewriteQuestion("What about at night?", HISTORY)
    assert.equal(result, "What about at night?")
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("askSchema accepts up to three history turns", () => {
  const parsed = askSchema.safeParse({
    question: "What about at night?",
    history: [
      { question: "First question", situation_summary: "First summary" },
      { question: "Second question", situation_summary: "Second summary" },
      { question: "Third question", situation_summary: "Third summary" },
    ],
  })
  assert.equal(parsed.success, true)
})

test("askSchema rejects more than three history turns", () => {
  const parsed = askSchema.safeParse({
    question: "What about at night?",
    history: Array.from({ length: 4 }, (_, index) => ({
      question: `Question ${index}`,
      situation_summary: "Summary",
    })),
  })
  assert.equal(parsed.success, false)
})

test("askSchema enforces history length caps", () => {
  const parsed = askSchema.safeParse({
    question: "What about at night?",
    history: [{ question: "Valid follow-up question", situation_summary: "x".repeat(501) }],
  })
  assert.equal(parsed.success, false)
})
