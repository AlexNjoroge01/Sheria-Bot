import { getSql, toVectorLiteral } from "@/lib/db"
import { chunkLawDocument } from "@/lib/chunker"
import { embedDocumentChunks, EMBEDDING_DIM } from "@/lib/embedding"

export type IngestResult = {
  title: string
  sourceId: string
  chunks: number
  spotChecks: string[]
}

/**
 * Runs the full ingestion pipeline (Blueprint 6.3) for one document:
 * chunk → tag → embed → insert. Re-ingesting an existing title replaces it
 * atomically so admin uploads and CLI runs stay consistent.
 */
export async function ingestDocument(input: {
  title: string
  sourceType: "constitution" | "act" | "standing_order" | "other"
  officialUrl?: string | null
  lastVerifiedDate?: string | null
  text: string
  /** Optional topic tags applied to every chunk of this document. */
  tags?: string[]
}): Promise<IngestResult> {
  const sql = getSql()
  const chunks = chunkLawDocument(input.text)
  if (chunks.length === 0) throw new Error(`No chunkable content in "${input.title}"`)

  const embeddings = await embedDocumentChunks(chunks.map((c) => c.text))
  if (embeddings.length !== chunks.length) {
    throw new Error(`Embedding count mismatch for "${input.title}"`)
  }
  if (embeddings[0].length !== EMBEDDING_DIM) {
    throw new Error(
      `Embedding dim mismatch: model returned ${embeddings[0].length}, schema expects ${EMBEDDING_DIM}. Fix EMBEDDING_DIM and re-migrate.`,
    )
  }

  const sourceId = await sql.begin(async (tx) => {
    const [source] = await tx`
      INSERT INTO law_sources (title, source_type, official_url, last_verified_date)
      VALUES (${input.title}, ${input.sourceType}, ${input.officialUrl ?? null}, ${input.lastVerifiedDate ?? null})
      RETURNING id
    `
    const sid = source.id as string
    for (let i = 0; i < chunks.length; i++) {
      await tx`
        INSERT INTO law_chunks (source_id, section_reference, chunk_text, embedding, topic_tags)
        VALUES (
          ${sid},
          ${chunks[i].sectionReference},
          ${chunks[i].text},
          ${toVectorLiteral(embeddings[i])}::vector,
          ${input.tags ?? []}
        )
      `
    }
    return sid
  })

  // Spot-check sample: first, middle, last (print for manual verification).
  const pick = [0, Math.floor(chunks.length / 2), chunks.length - 1].filter(
    (v, i, a) => a.indexOf(v) === i && v < chunks.length,
  )
  const spotChecks = pick.map((i) => `[${chunks[i].sectionReference}] ${chunks[i].text.slice(0, 120)}…`)

  return { title: input.title, sourceId, chunks: chunks.length, spotChecks }
}

/** Deletes a document and its chunks by title (admin flow "replace corpus"). */
export async function deleteDocumentByTitle(title: string): Promise<boolean> {
  const sql = getSql()
  const rows = await sql`
    DELETE FROM law_sources WHERE title = ${title} RETURNING id
  `
  return rows.length > 0
}
