import { getSql, toVectorLiteral } from "@/lib/db"
import { embedQuery, EMBEDDING_DIM } from "@/lib/embedding"
import { rerankChunks } from "@/lib/rerank"
import type { UsageInfo } from "@/lib/groq"

/**
 * Hybrid retrieval (Blueprint Phase 3):
 *   vector top-N  +  full-text top-N  +  explicit-citation matches
 *   → Reciprocal Rank Fusion (k=60)
 *   → reranker (Jina/Cohere/LLM/none)
 *   → best-of (vector, rerank) grounding floor
 *   → per-provision diversity cap
 *   → final K.
 *
 * The floor is applied after fusion/reranking and before the final slice, so
 * a boosted low-score chunk can never occupy a slot and then be filtered out.
 */

export type RetrievedChunk = {
  id: string
  citation: string
  sectionReference: string
  text: string
  similarity: number
  topicTags: string[]
  rrfScore: number
  vectorRank: number | null
  textRank: number | null
  citationRank: number | null
  rerankScore: number | null
}

export type CandidateRow = {
  id: string
  citation: string
  sectionReference: string
  text: string
  similarity: number
  topicTags: string[]
}

export type RankField = "vectorRank" | "textRank" | "citationRank"

export type CitationHint = {
  kind: "article" | "section" | "cap"
  number: string
  /** Postgres regex for section_reference, or null for a Cap-only hint. */
  pattern: string | null
  /** ILIKE pattern for the source title, or null. */
  sourcePattern: string | null
  label: string
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name] ?? fallback)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

function floatEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name] ?? fallback)
  return Number.isFinite(parsed) ? parsed : fallback
}

export const RETRIEVE_VECTOR_K = intEnv("RETRIEVE_VECTOR_K", 15, 5, 50)
export const RETRIEVE_TEXT_K = intEnv("RETRIEVE_TEXT_K", 15, 5, 50)
export const RETRIEVE_FUSED_K = intEnv("RETRIEVE_FUSED_K", 12, 4, 30)
export const RETRIEVE_FINAL_K = intEnv("RETRIEVE_FINAL_K", 4, 1, 10)
export const RETRIEVE_MAX_PER_PROVISION = intEnv("RETRIEVE_MAX_PER_PROVISION", 1, 1, 5)
export const RRF_K = intEnv("RRF_K", 60, 1, 200)
export const CITATION_K = intEnv("CITATION_K", 5, 1, 20)

/** Vector cosine floor for the grounding gate. */
export const MIN_SIMILARITY = floatEnv("MIN_SIMILARITY", 0.625)
/** Reranker score floor (0–1). Only applies when a reranker returned a score. */
export const MIN_RERANK_SCORE = floatEnv("MIN_RERANK_SCORE", 0.3)
/** Additive boost for chunks tagged with the classified category. */
export const TOPIC_TAG_BOOST = floatEnv("TOPIC_TAG_BOOST", 0.02)
/** Ambiguity band above the vector floor for general_rights questions. */
export const RETRIEVAL_AMBIGUITY_MARGIN = floatEnv("RETRIEVAL_AMBIGUITY_MARGIN", 0.005)
/** Top-two similarity gap that counts as ambiguous. */
export const RETRIEVAL_AMBIGUITY_GAP = floatEnv("RETRIEVAL_AMBIGUITY_GAP", 0.003)

/**
 * True when the pipeline should ask one clarifying question instead of
 * generating. Only `general_rights`/`unclear` questions are eligible, so a
 * specific traffic/arrest/search question is never downgraded merely because
 * its top score is close to the floor. A confident reranker rescues it.
 */
export function isAmbiguous(category: string, chunks: RetrievedChunk[]): boolean {
  if (category === "unclear") return true
  if (category !== "general_rights" || chunks.length === 0) return false

  const bestRerank = Math.max(...chunks.map((chunk) => chunk.rerankScore ?? -1))
  if (bestRerank >= MIN_RERANK_SCORE + 0.2) return false

  const similarities = chunks
    .map((chunk) => chunk.similarity)
    .sort((a, b) => b - a)
  const top = similarities[0] ?? 0
  const second = similarities[1] ?? 0

  if (top < MIN_SIMILARITY + RETRIEVAL_AMBIGUITY_MARGIN) return true
  if (similarities.length > 1 && top - second < RETRIEVAL_AMBIGUITY_GAP) return true
  return false
}

function sourceHint(query: string): string | null {
  const normalized = query.toLowerCase()
  if (/\bconstitution\b/.test(normalized)) return "%Constitution%"
  if (/\bcpc\b|criminal procedure|cap\.?\s*75\b/.test(normalized)) return "%Criminal Procedure%"
  if (/\bnps\b|national police|cap\.?\s*84\b/.test(normalized)) return "%National Police%"
  if (/\btraffic\b|cap\.?\s*403\b/.test(normalized)) return "%Traffic%"
  if (/\bipoa\b|independent policing/.test(normalized)) return "%Independent Policing%"
  return null
}

/**
 * Extracts an explicit statutory reference from the question:
 *   "Article 49", "section 29 CPC", "Cap 75", "Article 49(1)(b)".
 */
export function parseCitationHint(query: string): CitationHint | null {
  const article = query.match(/\barticle\s+(\d{1,3}[a-z]?)\b/i)
  const section = query.match(/\bsection\s+(\d{1,3}[a-z]?)\b/i)
  const cap = query.match(/\bcap\.?\s*(\d{1,3}[a-z]?)\b/i)
  const sourcePattern = sourceHint(query)

  if (article) {
    const number = article[1].toUpperCase()
    return {
      kind: "article",
      number,
      pattern: `\\marticle\\s+${number}\\M`,
      sourcePattern,
      label: `Article ${number}`,
    }
  }

  if (section) {
    const number = section[1].toUpperCase()
    return {
      kind: "section",
      number,
      pattern: `\\msection\\s+${number}\\M`,
      sourcePattern,
      label: `Section ${number}`,
    }
  }

  if (cap) {
    const number = cap[1].toUpperCase()
    return {
      kind: "cap",
      number,
      pattern: null,
      sourcePattern: `%Cap. ${number}%`,
      label: `Cap. ${number}`,
    }
  }

  return null
}

/** Strips the chunker's "(part n/m)" suffix to group siblings. */
export function baseProvision(reference: string): string {
  return reference.replace(/\s*\(part\s+\d+\s*\/\s*\d+\)\s*$/i, "").trim()
}

/**
 * Reciprocal Rank Fusion: each list contributes 1/(k + rank). A chunk in
 * several lists accumulates. Citation-shortcut rows are just another list.
 */
export function fuseCandidates(
  lists: Array<{ field: RankField; rows: CandidateRow[] }>,
  rrfK: number,
): RetrievedChunk[] {
  const fused = new Map<string, RetrievedChunk>()

  for (const list of lists) {
    list.rows.forEach((row, index) => {
      const rank = index + 1
      const contribution = 1 / (rrfK + rank)
      const existing = fused.get(row.id)

      if (!existing) {
        fused.set(row.id, {
          ...row,
          rrfScore: contribution,
          vectorRank: list.field === "vectorRank" ? rank : null,
          textRank: list.field === "textRank" ? rank : null,
          citationRank: list.field === "citationRank" ? rank : null,
          rerankScore: null,
        })
        return
      }

      existing.rrfScore += contribution
      if (list.field === "vectorRank" && existing.vectorRank === null) {
        existing.vectorRank = rank
      }
      if (list.field === "textRank" && existing.textRank === null) {
        existing.textRank = rank
      }
      if (list.field === "citationRank" && existing.citationRank === null) {
        existing.citationRank = rank
      }
      existing.similarity = Math.max(existing.similarity, row.similarity)
      existing.topicTags = Array.from(new Set([...existing.topicTags, ...row.topicTags]))
    })
  }

  return [...fused.values()].sort(
    (a, b) => b.rrfScore - a.rrfScore || b.similarity - a.similarity,
  )
}

/**
 * Per-provision diversity: at most `maxPerProvision` siblings in the first
 * pass. If that leaves fewer than K, the remaining slots are filled from the
 * skipped siblings (still in ranked order).
 */
export function selectDiverse(
  chunks: RetrievedChunk[],
  k: number,
  maxPerProvision = RETRIEVE_MAX_PER_PROVISION,
): RetrievedChunk[] {
  const selected: RetrievedChunk[] = []
  const skipped: RetrievedChunk[] = []
  const counts = new Map<string, number>()

  for (const chunk of chunks) {
    if (selected.length >= k) break
    const key = baseProvision(chunk.sectionReference)
    const count = counts.get(key) ?? 0
    if (count >= maxPerProvision) {
      skipped.push(chunk)
      continue
    }
    selected.push(chunk)
    counts.set(key, count + 1)
  }

  for (const chunk of skipped) {
    if (selected.length >= k) break
    selected.push(chunk)
  }

  return selected
}

function mapRow(row: Record<string, unknown>): CandidateRow {
  return {
    id: row.id as string,
    citation: row.citation as string,
    sectionReference: row.section_reference as string,
    text: row.text as string,
    similarity: Number(row.similarity),
    topicTags: (row.topic_tags as string[] | null) ?? [],
  }
}

export async function retrieveChunks(
  question: string,
  category?: string,
  options?: { onUsage?: (info: UsageInfo) => void },
): Promise<{
  /** Final K survivors after the grounding floor + diversity cap. */
  chunks: RetrievedChunk[]
  /** All fused/reranked candidates (for diagnostics and eval context). */
  candidates: RetrievedChunk[]
  queryDim: number
}> {
  const queryEmbedding = await embedQuery(question)
  if (queryEmbedding.length !== EMBEDDING_DIM) {
    throw new Error(
      `Embedding dim mismatch: query ${queryEmbedding.length}, schema ${EMBEDDING_DIM}`,
    )
  }

  const vectorLiteral = toVectorLiteral(queryEmbedding)
  const tagCategory = category ?? "general_rights"
  const sql = getSql()
  const hint = parseCitationHint(question)

  const vectorQuery = sql`
    WITH candidates AS (
      SELECT
        c.id,
        s.title || ' — ' || c.section_reference AS citation,
        c.section_reference,
        c.chunk_text AS text,
        1 - (c.embedding <=> ${vectorLiteral}::vector) AS similarity,
        c.topic_tags,
        CASE WHEN c.topic_tags && ${[tagCategory]}::text[] THEN 1 ELSE 0 END AS boost
      FROM law_chunks c
      JOIN law_sources s ON s.id = c.source_id
    )
    SELECT id, citation, section_reference, text, similarity, topic_tags
    FROM candidates
    ORDER BY similarity + boost * ${TOPIC_TAG_BOOST}::double precision DESC
    LIMIT ${RETRIEVE_VECTOR_K}
  `

  const textQuery = sql`
    WITH query AS (
      SELECT websearch_to_tsquery('english', ${question}) AS tsq
    )
    SELECT
      c.id,
      s.title || ' — ' || c.section_reference AS citation,
      c.section_reference,
      c.chunk_text AS text,
      1 - (c.embedding <=> ${vectorLiteral}::vector) AS similarity,
      c.topic_tags
    FROM law_chunks c
    JOIN law_sources s ON s.id = c.source_id
    CROSS JOIN query q
    WHERE c.search_vector @@ q.tsq
    ORDER BY ts_rank_cd(c.search_vector, q.tsq) DESC
    LIMIT ${RETRIEVE_TEXT_K}
  `

  const citationQuery = hint
    ? sql`
        SELECT
          c.id,
          s.title || ' — ' || c.section_reference AS citation,
          c.section_reference,
          c.chunk_text AS text,
          1 - (c.embedding <=> ${vectorLiteral}::vector) AS similarity,
          c.topic_tags
        FROM law_chunks c
        JOIN law_sources s ON s.id = c.source_id
        WHERE (${hint.pattern}::text IS NULL OR c.section_reference ~* ${hint.pattern})
          AND (${hint.sourcePattern}::text IS NULL OR s.title ILIKE ${hint.sourcePattern})
        ORDER BY similarity DESC
        LIMIT ${CITATION_K}
      `
    : Promise.resolve([])

  const [vectorRows, textRows, citationRows] = await Promise.all([
    vectorQuery,
    textQuery,
    citationQuery,
  ])

  const fused = fuseCandidates(
    [
      { field: "vectorRank", rows: (vectorRows as Record<string, unknown>[]).map(mapRow) },
      { field: "textRank", rows: (textRows as Record<string, unknown>[]).map(mapRow) },
      { field: "citationRank", rows: (citationRows as Record<string, unknown>[]).map(mapRow) },
    ],
    RRF_K,
  ).slice(0, Math.max(RETRIEVE_FUSED_K, RETRIEVE_FINAL_K))

  const reranked = await rerankChunks(question, fused, fused.length, options)
  const ranked = reranked.length > 0 ? reranked : fused

  const survivors = ranked.filter(
    (chunk) =>
      chunk.similarity >= MIN_SIMILARITY ||
      (chunk.rerankScore !== null && chunk.rerankScore >= MIN_RERANK_SCORE),
  )

  return {
    chunks: selectDiverse(survivors, RETRIEVE_FINAL_K),
    candidates: ranked,
    queryDim: queryEmbedding.length,
  }
}
