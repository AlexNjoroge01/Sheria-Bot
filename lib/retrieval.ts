import { getSql, toVectorLiteral } from "@/lib/db"
import { embedQuery, EMBEDDING_DIM } from "@/lib/embedding"

/**
 * Vector retrieval (Blueprint Section 7, steps 4–5) against law_chunks.
 * Returns top N chunks above the cosine-similarity floor — the grounding
 * check inputs. Topic filtering (step 3's category) is applied as a soft
 * boost: tagged chunks win ties, but cross-topic matches still surface.
 */

export type RetrievedChunk = {
  citation: string
  text: string
  similarity: number
}

export const RETRIEVE_TOP_N = Number(process.env.RETRIEVE_TOP_N ?? 6)
/** Cosine similarity floor for the grounding check (Blueprint step 6).
 * Calibrated against gemini-embedding-001 on the current corpus: in-corpus
 * legal questions score ≥ ~0.60 at top-1; clearly off-corpus questions peak
 * ≤ ~0.56. Adjust via env if the embedding model or corpus changes materially.
 */
export const MIN_SIMILARITY = Number(process.env.MIN_SIMILARITY ?? 0.58)

export async function retrieveChunks(question: string, category?: string): Promise<{
  chunks: RetrievedChunk[]
  queryDim: number
}> {
  const queryEmbedding = await embedQuery(question)
  if (queryEmbedding.length !== EMBEDDING_DIM) {
    throw new Error(
      `Embedding dim mismatch: query ${queryEmbedding.length}, schema ${EMBEDDING_DIM}`,
    )
  }
  const vectorLiteral = toVectorLiteral(queryEmbedding)
  const sql = getSql()

  const rows = category
    ? await sql`
        SELECT
          q.citation,
          q.text,
          q.similarity
        FROM (
          SELECT
            s.title || ' — ' || c.section_reference AS citation,
            c.chunk_text AS text,
            1 - (c.embedding <=> ${vectorLiteral}::vector) AS similarity,
            CASE WHEN c.topic_tags && ${[category]}::text[] THEN 1 ELSE 0 END AS boost
          FROM law_chunks c
          JOIN law_sources s ON s.id = c.source_id
        ) q
        ORDER BY q.similarity + q.boost * 0.02 DESC
        LIMIT ${RETRIEVE_TOP_N}
      `
    : await sql`
        SELECT
          s.title || ' — ' || c.section_reference AS citation,
          c.chunk_text AS text,
          1 - (c.embedding <=> ${vectorLiteral}::vector) AS similarity
        FROM law_chunks c
        JOIN law_sources s ON s.id = c.source_id
        ORDER BY c.embedding <=> ${vectorLiteral}::vector
        LIMIT ${RETRIEVE_TOP_N}
      `

  return {
    chunks: rows.map((row) => ({
      citation: row.citation as string,
      text: row.text as string,
      similarity: Number(row.similarity),
    })),
    queryDim: queryEmbedding.length,
  }
}
