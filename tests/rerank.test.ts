import { test } from "node:test"
import assert from "node:assert/strict"
import { rerankChunks, rerankProvider } from "@/lib/rerank"
import type { RetrievedChunk } from "@/lib/retrieval"

function chunk(id: string, rrfScore: number): RetrievedChunk {
  return {
    id,
    citation: `Test Act — Section ${id}`,
    sectionReference: `Section ${id}`,
    text: `passage ${id}`,
    similarity: 0.7,
    topicTags: [],
    rrfScore,
    vectorRank: 1,
    textRank: null,
    citationRank: null,
    rerankScore: null,
  }
}

function withEnv<T>(updates: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> | T {
  const previous: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(updates)) {
    previous[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  const restore = () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  try {
    const result = fn()
    if (result instanceof Promise) return result.finally(restore)
    restore()
    return result
  } catch (error) {
    restore()
    throw error
  }
}

test("rerankProvider defaults to jina", () =>
  withEnv({ RERANK_PROVIDER: undefined }, () => {
    assert.equal(rerankProvider(), "jina")
  }))

test("rerankProvider accepts known providers and rejects unknown values", () =>
  withEnv({ RERANK_PROVIDER: "cohere" }, () => {
    assert.equal(rerankProvider(), "cohere")
    process.env.RERANK_PROVIDER = "bogus"
    assert.equal(rerankProvider(), "none")
  }))

test("none preserves RRF order", () =>
  withEnv({ RERANK_PROVIDER: "none" }, async () => {
    const chunks = [chunk("a", 0.02), chunk("b", 0.01)]
    const result = await rerankChunks("question", chunks, 2)
    assert.deepEqual(result.map((item) => item.id), ["a", "b"])
  }))

test("a missing hosted key falls back to RRF order", () =>
  withEnv({ RERANK_PROVIDER: "jina", JINA_API_KEY: undefined }, async () => {
    const chunks = [chunk("a", 0.02), chunk("b", 0.01)]
    const result = await rerankChunks("question", chunks, 2)
    assert.deepEqual(result.map((item) => item.id), ["a", "b"])
  }))
