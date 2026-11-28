import { createHash } from "node:crypto"
import { answerSchema, type Answer } from "@/lib/answer-schema"
import { getSql } from "@/lib/db"
import type { QuestionCategory } from "@/lib/validation"

/**
 * Answer cache (Blueprint Phase 7).
 *
 * Only standalone questions are cached. The key is a hash of the normalized
 * question + current corpus_version, so a corpus update invalidates old
 * entries naturally. Refusals and generation failures are never stored.
 */

export function normalizeCacheQuestion(question: string): string {
  return question
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[?.!]+$/g, "")
    .trim()
}

export function cacheKey(question: string, corpusVersion: string): string {
  return createHash("sha256")
    .update(`${normalizeCacheQuestion(question)}|${corpusVersion}`)
    .digest("hex")
}

export async function currentCorpusVersion(): Promise<string> {
  const rows = await getSql()`
    SELECT max(corpus_version) AS version FROM law_sources
  `
  return (rows[0]?.version as string | null) ?? "unversioned"
}

export async function getCachedAnswer(
  question: string,
  corpusVersion: string,
): Promise<{ answer: Answer; category: QuestionCategory } | null> {
  const key = cacheKey(question, corpusVersion)
  const rows = await getSql()`
    SELECT answer, category
    FROM answer_cache
    WHERE key = ${key} AND expires_at > now()
    LIMIT 1
  `
  const row = rows[0]
  if (!row) return null

  const parsed = answerSchema.safeParse(row.answer)
  if (!parsed.success) {
    // A corrupt/old row must never be served.
    await getSql()`DELETE FROM answer_cache WHERE key = ${key}`
    return null
  }

  return {
    answer: parsed.data,
    category: row.category as QuestionCategory,
  }
}

export async function setCachedAnswer(
  question: string,
  corpusVersion: string,
  category: QuestionCategory,
  answer: Answer,
): Promise<void> {
  const ttlHours = Number(process.env.ANSWER_CACHE_TTL_HOURS ?? 24)
  if (!Number.isFinite(ttlHours) || ttlHours <= 0) return

  const key = cacheKey(question, corpusVersion)
  const sql = getSql()
  await sql`
    INSERT INTO answer_cache (key, answer, category, corpus_version, expires_at)
    VALUES (
      ${key},
      ${sql.json(answer)},
      ${category},
      ${corpusVersion},
      now() + make_interval(hours => ${ttlHours})
    )
    ON CONFLICT (key) DO UPDATE SET
      answer = EXCLUDED.answer,
      category = EXCLUDED.category,
      corpus_version = EXCLUDED.corpus_version,
      created_at = now(),
      expires_at = EXCLUDED.expires_at
  `

  if (Math.random() < 0.01) {
    void sql`DELETE FROM answer_cache WHERE expires_at < now()`.catch((error) =>
      console.error("[cache] cleanup failed:", error),
    )
  }
}

export async function deleteCachedAnswer(question: string, corpusVersion: string): Promise<void> {
  const key = cacheKey(question, corpusVersion)
  await getSql()`DELETE FROM answer_cache WHERE key = ${key}`
}
