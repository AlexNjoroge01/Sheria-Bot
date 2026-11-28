import { createHash } from "node:crypto"
import { getSql, toVectorLiteral } from "@/lib/db"
import { chunkLawDocument } from "@/lib/chunker"
import { embedDocumentChunks, EMBEDDING_DIM } from "@/lib/embedding"
import { inferChunkTags, mergeTags } from "@/lib/tagging"

export type IngestResult = {
  title: string
  sourceId: string
  chunks: number
  /** True when an existing source with the same title was replaced. */
  replaced: boolean
  spotChecks: string[]
}

type ChunkRow = {
  source_id: string
  section_reference: string
  chunk_text: string
  embedding: string
  topic_tags: string[]
  content_hash: string
}

/**
 * Runs the full ingestion pipeline (Blueprint 6.3) for one document:
 * chunk → tag → embed → replace-by-title in one transaction.
 *
 * Embeddings are generated *before* the transaction. If Gemini fails, the
 * existing document is untouched. Inside the transaction we delete any source
 * with the same title (cascading its chunks), insert the new source and batch
 * insert all new chunks. A failure inside the transaction rolls the whole
 * replacement back.
 */
export async function ingestDocument(input: {
  title: string
  sourceType: "constitution" | "act" | "standing_order" | "other"
  officialUrl?: string | null
  lastVerifiedDate?: string | null
  /** Corpus snapshot version; defaults to lastVerifiedDate, then now. */
  corpusVersion?: string | null
  text: string
  /** Optional document-level topic tags merged with per-chunk inference. */
  tags?: string[]
}): Promise<IngestResult> {
  const sql = getSql()
  const chunks = chunkLawDocument(input.text)
  if (chunks.length === 0) throw new Error(`No chunkable content in "${input.title}"`)

  // Duplicate provision keys would violate the (source_id, section_reference)
  // unique index and usually mean a bad PDF conversion or heading.
  const seen = new Set<string>()
  for (const chunk of chunks) {
    if (seen.has(chunk.sectionReference)) {
      throw new Error(
        `Duplicate section reference "${chunk.sectionReference}" in "${input.title}" — fix the draft headings before ingesting.`,
      )
    }
    seen.add(chunk.sectionReference)
  }

  const embeddings = await embedDocumentChunks(chunks.map((chunk) => chunk.text))
  if (embeddings.length !== chunks.length) {
    throw new Error(`Embedding count mismatch for "${input.title}"`)
  }
  if (embeddings[0].length !== EMBEDDING_DIM) {
    throw new Error(
      `Embedding dim mismatch: model returned ${embeddings[0].length}, schema expects ${EMBEDDING_DIM}. Fix EMBEDDING_DIM and re-migrate.`,
    )
  }

  const corpusVersion =
    input.corpusVersion ?? input.lastVerifiedDate ?? new Date().toISOString()

  // Build the row payload before opening the transaction. The source id is
  // filled in after the law_sources insert.
  const rowsWithoutSource = chunks.map((chunk, index) => ({
    section_reference: chunk.sectionReference,
    chunk_text: chunk.text,
    embedding: toVectorLiteral(embeddings[index]),
    topic_tags: mergeTags(input.tags, inferChunkTags(chunk.sectionReference, chunk.text)),
    content_hash: createHash("sha256").update(chunk.text).digest("hex"),
  }))

  const replacement = await sql.begin(async (tx) => {
    const removed = await tx`
      DELETE FROM law_sources WHERE title = ${input.title} RETURNING id
    `

    const [source] = await tx`
      INSERT INTO law_sources (title, source_type, official_url, last_verified_date, corpus_version)
      VALUES (
        ${input.title},
        ${input.sourceType},
        ${input.officialUrl ?? null},
        ${input.lastVerifiedDate ?? null},
        ${corpusVersion}
      )
      RETURNING id
    `
    const sourceId = source.id as string

    const rows: ChunkRow[] = rowsWithoutSource.map((row) => ({
      source_id: sourceId,
      ...row,
    }))

    // One statement for the whole document (not row-by-row).
    await tx`
      INSERT INTO law_chunks (source_id, section_reference, chunk_text, embedding, topic_tags, content_hash)
      SELECT source_id, section_reference, chunk_text, embedding::vector, topic_tags, content_hash
      FROM jsonb_to_recordset(${tx.json(rows)}) AS x(
        source_id uuid,
        section_reference text,
        chunk_text text,
        embedding text,
        topic_tags text[],
        content_hash text
      )
    `

    return { sourceId, replaced: removed.length > 0 }
  })

  // Spot-check sample: first, middle, last (print for manual verification).
  const pick = [0, Math.floor(chunks.length / 2), chunks.length - 1].filter(
    (value, index, array) => array.indexOf(value) === index && value < chunks.length,
  )
  const spotChecks = pick.map(
    (index) => `[${chunks[index].sectionReference}] ${chunks[index].text.slice(0, 120)}…`,
  )

  return {
    title: input.title,
    sourceId: replacement.sourceId,
    chunks: chunks.length,
    replaced: replacement.replaced,
    spotChecks,
  }
}

/** Deletes a document and its chunks by title (admin flow "remove source"). */
export async function deleteDocumentByTitle(title: string): Promise<boolean> {
  const sql = getSql()
  const rows = await sql`
    DELETE FROM law_sources WHERE title = ${title} RETURNING id
  `
  return rows.length > 0
}
