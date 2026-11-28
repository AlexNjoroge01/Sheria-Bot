import { test } from "node:test"
import assert from "node:assert/strict"
import { generationChain, parseJsonObject } from "@/lib/generate"
import { answerSchema, clarificationAnswer } from "@/lib/answer-schema"

function withEnv<T>(
  updates: Record<string, string | undefined>,
  fn: () => T,
): T {
  const previous: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(updates)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return fn()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test("generationChain orders Groq → Gemini → OpenRouter", () =>
  withEnv(
    {
      CHAT_MODEL_PRIMARY: "primary",
      CHAT_MODEL_FALLBACKS: "fallback1,fallback2",
      GEMINI_API_KEY: "gemini-key",
      GEMINI_CHAT_MODEL: "gemini-test",
      OPENROUTER_API_KEY: "openrouter-key",
      OPENROUTER_CHAT_MODEL: "openrouter-test",
    },
    () => {
      assert.deepEqual(
        generationChain().map((target) => `${target.provider}:${target.model}`),
        [
          "groq:primary",
          "groq:fallback1",
          "groq:fallback2",
          "gemini:gemini-test",
          "openrouter:openrouter-test",
        ],
      )
    },
  ))

test("generationChain skips Gemini without a key", () =>
  withEnv(
    {
      CHAT_MODEL_PRIMARY: "primary",
      CHAT_MODEL_FALLBACKS: "fallback",
      GEMINI_API_KEY: undefined,
      OPENROUTER_API_KEY: undefined,
    },
    () => {
      assert.deepEqual(
        generationChain().map((target) => target.provider),
        ["groq", "groq"],
      )
    },
  ))

test("generationChain skips OpenRouter without a key", () =>
  withEnv(
    {
      CHAT_MODEL_PRIMARY: "primary",
      CHAT_MODEL_FALLBACKS: "fallback",
      GEMINI_API_KEY: "gemini-key",
      GEMINI_CHAT_MODEL: "gemini-test",
      OPENROUTER_API_KEY: undefined,
    },
    () => {
      assert.deepEqual(
        generationChain().map((target) => target.provider),
        ["groq", "groq", "gemini"],
      )
    },
  ))

test("generationChain deduplicates repeated models", () =>
  withEnv(
    {
      CHAT_MODEL_PRIMARY: "primary",
      CHAT_MODEL_FALLBACKS: "primary,fallback,fallback",
      GEMINI_API_KEY: undefined,
      OPENROUTER_API_KEY: undefined,
    },
    () => {
      assert.deepEqual(
        generationChain().map((target) => target.model),
        ["primary", "fallback"],
      )
    },
  ))

test("parseJsonObject extracts a fenced JSON object", () => {
  assert.deepEqual(parseJsonObject('```json\n{"situation_summary":"ok"}\n```'), {
    situation_summary: "ok",
  })
})

test("parseJsonObject extracts JSON surrounded by prose", () => {
  assert.deepEqual(parseJsonObject('Here is the answer: {"a": 1} — done.'), { a: 1 })
})

test("parseJsonObject rejects arrays and invalid JSON", () => {
  assert.throws(() => parseJsonObject("[1,2,3]"))
  assert.throws(() => parseJsonObject("not json"))
})

test("clarificationAnswer fits the answer schema and asks one question", () => {
  const answer = clarificationAnswer()
  assert.equal(answerSchema.safeParse(answer).success, true)
  assert.equal(answer.what_you_can_do.length, 1)
  assert.equal(answer.sources.length, 0)
  assert.equal(answer.your_rights.length, 0)
  assert.ok(answer.confidence_note)
})
