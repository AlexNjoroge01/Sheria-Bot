/**
 * Law chunker — Blueprint Section 6.2:
 * chunks are coherent legal provisions, not arbitrary slices. A law clause has
 * a bounded meaning; splitting mid-clause produces confidently wrong citations,
 * which is the hallucination risk this app must never ship.
 *
 * Input format: markdown-ish law text where provisions start with a heading or
 * an inline marker like `#### Article 49` / `### Section 107`. Long provisions
 * are split at sub-clause boundaries `(1) (2) (3)` — never mid-sentence.
 */

type Chunk = { sectionReference: string; text: string }

/**
 * Character budget: Gemini embedding input caps at 2,048 tokens; we target far
 * under that (~250 tokens ≈ 1,000 chars) for retrieval quality, with a hard
 * cap well inside the token limit. Both values are env-configurable because
 * they are corpus/embedding-model dependent (Blueprint global rules).
 */
const TARGET_CHUNK_CHARS = Number(process.env.CHUNK_TARGET_CHARS ?? 1_400)
const HARD_CAP_CHARS = Number(process.env.CHUNK_HARD_CAP_CHARS ?? 2_400)

const HEADING_RE =
  /^\s*(?:#{1,6}\s+)?((?:ARTICLE|Article|SECTION|Section|Part|SCHEDULE|Schedule|CAP|Cap\.?)\s+[0-9]+(?:[A-Za-z(){}]*)[A-Za-z]*(?:\s*[-–—:]\s*.{0,160})?)\s*$/

/** Splits a document into provision blocks keyed by their section reference. */
function splitProvisions(text: string): Array<{ reference: string; body: string }> {
  const lines = text.split(/\r?\n/)
  const provisions: Array<{ reference: string; body: string[] }> = []
  let current: { reference: string; body: string[] } | null = null

  for (const line of lines) {
    // Any markdown heading starts a new provision; heading text is the citation.
    const mdHeading = line.match(/^#{1,6}\s+(.+)/)
    const bareHeading = line.match(HEADING_RE)
    if (mdHeading || bareHeading) {
      if (current && current.body.join("\n").trim()) provisions.push(current)
      current = {
        reference: (mdHeading?.[1] ?? bareHeading?.[1])!.trim(),
        body: [],
      }
    } else {
      if (!current) current = { reference: "Preamble", body: [] }
      current.body.push(line)
    }
  }
  if (current && current.body.join("\n").trim()) provisions.push(current)

  return provisions
    .map((p) => ({
      reference: p.reference,
      body: p.body.join("\n").trim(),
    }))
    .filter((p) => p.body.length > 40) // drop stray headings with no substance
}

/**
 * Splits one provision body into ≤HARD_CAP chunks at sub-clause boundaries.
 * Sub-clauses look like `(<n>)` at the start of a line.
 */
function packProvision(reference: string, body: string): Chunk[] {
  const bodyLines = body.split(/\r?\n/)
  const pieces: string[] = []
  let buffer: string[] = []

  const flush = () => {
    const joined = buffer.join("\n").trim()
    if (joined) pieces.push(joined)
    buffer = []
  }

  for (const line of bodyLines) {
    const trimmed = line.trim()
    const isSubClause = /^\(\d+\)/.test(trimmed)
    const isParagraph = buffer.length > 0 && !buffer[buffer.length - 1].trim() && trimmed
    if (isSubClause || isParagraph) {
      if (buffer.join("").length + line.length > TARGET_CHUNK_CHARS) flush()
    }
    buffer.push(line)
    if (buffer.join("").length > HARD_CAP_CHARS) flush()
  }
  flush()

  // Final safety: force-split anything still over the hard cap at sentence ends.
  const out: string[] = []
  for (const piece of pieces) {
    if (piece.length <= HARD_CAP_CHARS) {
      out.push(piece)
      continue
    }
    const sentences = piece.split(/(?<=\.)\s+/)
    let acc = ""
    for (const sentence of sentences) {
      if ((acc + " " + sentence).trim().length > HARD_CAP_CHARS && acc) {
        out.push(acc.trim())
        acc = sentence
      } else {
        acc = acc ? `${acc} ${sentence}` : sentence
      }
    }
    if (acc.trim()) out.push(acc.trim())
  }

  if (out.length === 1) return [{ sectionReference: reference, text: out[0] }]
  return out.map((text, i) => ({
    sectionReference: `${reference} (part ${i + 1}/${out.length})`,
    text,
  }))
}

export function chunkLawDocument(text: string): Chunk[] {
  const provisions = splitProvisions(text)
  const chunks: Chunk[] = []
  for (const provision of provisions) {
    if (provision.body.length <= HARD_CAP_CHARS * 2 / 3) {
      // Small provision → keep whole; avoids noisy "(part 1/2)" suffixes.
      chunks.push({ sectionReference: provision.reference, text: provision.body })
    } else {
      chunks.push(...packProvision(provision.reference, provision.body))
    }
  }
  return chunks
}

/**
 * Corpus front matter, written as a comment block at the top of each .md file:
 *
 * <!--
 * title: Constitution of Kenya, 2010
 * source_type: constitution
 * official_url: https://www.kenyalaw.org/...
 * last_verified: 2026-10-23
 * tags: general_rights, arrest
 * -->
 */
export function parseCorpusFile(raw: string): {
  meta: {
    title: string
    sourceType: "constitution" | "act" | "standing_order" | "other"
    officialUrl: string | null
    lastVerified: string | null
    corpusVersion: string | null
    tags: string[]
  }
  body: string
} {
  const frontMatterMatch = raw.match(/^\s*<!--\s*\n([\s\S]*?)-->\s*\n?/)
  const meta: Record<string, string> = {}
  if (frontMatterMatch) {
    for (const line of frontMatterMatch[1].split(/\r?\n/)) {
      const kv = line.match(/([a-z_]+):\s*(.+)/)
      if (kv) meta[kv[1].trim()] = kv[2].trim()
    }
  }
  const body = frontMatterMatch ? raw.slice(frontMatterMatch[0].length) : raw
  const sourceType = (meta.source_type ?? "other") as
    | "constitution"
    | "act"
    | "standing_order"
    | "other"

  if (!meta.title) throw new Error("Corpus file is missing `title:` in its <!-- --> header")
  if (!["constitution", "act", "standing_order", "other"].includes(meta.source_type ?? "")) {
    throw new Error(`Corpus file ${meta.title}: unknown source_type "${meta.source_type}"`)
  }

  return {
    meta: {
      title: meta.title,
      sourceType,
      officialUrl: meta.official_url || null,
      lastVerified: meta.last_verified || null,
      corpusVersion: meta.corpus_version || null,
      tags: (meta.tags ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    },
    body,
  }
}

export const chunkerInternals = { splitProvisions, packProvision }
