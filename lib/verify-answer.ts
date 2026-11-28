import { citationsMatch } from "@/lib/citations"
import type { Answer } from "@/lib/answer-schema"
import type { RetrievedChunk } from "@/lib/retrieval"

/**
 * Mechanical citation verification (Blueprint Phase 5).
 *
 * Every right/power claim and every `sources` entry must point at a chunk that
 * was actually retrieved. A citation that only "looks plausible" is dropped.
 * Surviving claims also get a lightweight lexical-support check; weak support
 * is flagged in `confidence_note` but does not drop the claim.
 */

const STOPWORDS = new Set(
  `a an and are as at be been being but by can could did do does for from had has have he her him his how i if in into is it its may might more most must my no not of on or our out over shall she should so some such than that the their them then there these they this those to under up us was we were what when where which who why will with would you your`.split(
    /\s+/,
  ),
)

function stem(token: string): string {
  if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3)
  if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`
  if (token.length > 4 && token.endsWith("ed")) return token.slice(0, -2)
  if (token.length > 4 && token.endsWith("es")) return token.slice(0, -2)
  if (token.length > 3 && token.endsWith("s")) return token.slice(0, -1)
  return token
}

/** Lowercase, strip punctuation/stopwords and apply a conservative stem. */
export function tokenizeForSupport(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 2 && !STOPWORDS.has(token))
    .map(stem)
}

/** Fraction of unique claim terms that appear in the passage. */
export function lexicalOverlap(claim: string, passage: string): number {
  const claimTerms = [...new Set(tokenizeForSupport(claim))]
  if (claimTerms.length === 0) return 0
  const passageTerms = new Set(tokenizeForSupport(passage))
  const hits = claimTerms.filter((term) => passageTerms.has(term)).length
  return hits / claimTerms.length
}

export type ClaimKind = "right" | "power"

export type ClaimCheck = {
  kind: ClaimKind
  claim: string
  citation: string
  matched: RetrievedChunk | null
  overlap: number
  supported: boolean
  weak: boolean
}

export type CitationVerification = {
  answer: Answer
  claims: ClaimCheck[]
  droppedClaims: ClaimCheck[]
  weakClaims: ClaimCheck[]
  unsupportedSources: string[]
  validSources: string[]
  rebuiltSources: string[]
  shouldRefuse: boolean
  totalCitations: number
  validCitations: number
  citationValidity: number | null
  repaired: boolean
  notes: string[]
}

export type VerifyOptions = {
  minOverlap?: number
  repaired?: boolean
}

function minOverlapFromEnv(): number {
  const parsed = Number(process.env.CITATION_SUPPORT_MIN_OVERLAP ?? 0.15)
  return Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0.15
}

function findBestMatch(
  citation: string,
  claim: string,
  retrieved: RetrievedChunk[],
): { chunk: RetrievedChunk; overlap: number } | null {
  let best: { chunk: RetrievedChunk; overlap: number } | null = null

  for (const chunk of retrieved) {
    if (!citationsMatch(citation, chunk.citation)) continue
    const overlap = lexicalOverlap(claim, chunk.text)
    if (
      !best ||
      overlap > best.overlap ||
      (overlap === best.overlap && chunk.similarity > best.chunk.similarity)
    ) {
      best = { chunk, overlap }
    }
  }

  return best
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

export function verifyAnswer(
  answer: Answer,
  retrieved: RetrievedChunk[],
  options: VerifyOptions = {},
): CitationVerification {
  const minOverlap = options.minOverlap ?? minOverlapFromEnv()
  const repaired = options.repaired ?? false

  const claims: ClaimCheck[] = []
  const check = (kind: ClaimKind, claim: string, citation: string) => {
    const best = findBestMatch(citation, claim, retrieved)
    const overlap = best?.overlap ?? 0
    claims.push({
      kind,
      claim,
      citation,
      matched: best?.chunk ?? null,
      overlap,
      supported: Boolean(best),
      weak: Boolean(best) && overlap < minOverlap,
    })
  }

  for (const item of answer.your_rights) check("right", item.right, item.source)
  for (const item of answer.what_they_can_legally_do) check("power", item.point, item.source)

  const droppedClaims = claims.filter((claim) => !claim.supported)
  const survivingClaims = claims.filter((claim) => claim.supported)
  const weakClaims = survivingClaims.filter((claim) => claim.weak)

  const validSources = unique(
    answer.sources.filter((source) =>
      retrieved.some((chunk) => citationsMatch(source, chunk.citation)),
    ),
  )
  const unsupportedSources = unique(
    answer.sources.filter(
      (source) => !retrieved.some((chunk) => citationsMatch(source, chunk.citation)),
    ),
  )

  const rebuiltSources = unique([
    ...survivingClaims.map((claim) => claim.citation),
    ...validSources,
  ])

  const originalClaimCount = answer.your_rights.length + answer.what_they_can_legally_do.length
  const shouldRefuse =
    rebuiltSources.length === 0 ||
    (originalClaimCount > 0 && survivingClaims.length === 0)

  const totalCitations = originalClaimCount + answer.sources.length
  const validCitations = survivingClaims.length + validSources.length
  const citationValidity = totalCitations > 0 ? validCitations / totalCitations : null

  const notes: string[] = []
  if (droppedClaims.length > 0) {
    notes.push("Some generated points could not be verified against the retrieved law and were removed.")
  }
  if (unsupportedSources.length > 0) {
    notes.push("Some listed sources were not found in the retrieved law and were removed.")
  }
  if (weakClaims.length > 0) {
    notes.push("Some points had only weak textual overlap with the cited excerpts.")
  }
  if (repaired) {
    notes.push("The answer was regenerated once because some citations could not be verified.")
  }

  const existingNote = answer.confidence_note?.trim()
  const confidenceNote = [existingNote, ...notes].filter(Boolean).join(" ")

  const verifiedAnswer: Answer = {
    ...answer,
    your_rights: survivingClaims
      .filter((claim) => claim.kind === "right")
      .map((claim) => ({ right: claim.claim, source: claim.citation })),
    what_they_can_legally_do: survivingClaims
      .filter((claim) => claim.kind === "power")
      .map((claim) => ({ point: claim.claim, source: claim.citation })),
    sources: rebuiltSources,
    ...(confidenceNote ? { confidence_note: confidenceNote } : {}),
  }

  return {
    answer: verifiedAnswer,
    claims,
    droppedClaims,
    weakClaims,
    unsupportedSources,
    validSources,
    rebuiltSources,
    shouldRefuse,
    totalCitations,
    validCitations,
    citationValidity,
    repaired,
    notes,
  }
}
