import type { RetrievedChunk } from "@/lib/retrieval"

/**
 * Citation normalization + matching (Blueprint Phase 5 groundwork).
 *
 * Retrieved citations have the shape:
 *   "<source title> — <section reference>"
 * e.g. "Constitution of Kenya, 2010 (Bill of Rights subset) — Article 49 — Rights of arrested persons"
 *
 * Generated citations are frequently more specific than the chunk heading
 * (e.g. "Constitution of Kenya, 2010 — Article 49(1)(b)") or slightly
 * abbreviated ("NPS Act — Section 60"). Matching therefore compares the
 * source family plus the base provision key, not the full string.
 */

export type SourceFamily = "constitution" | "nps" | "traffic" | "ipoa" | "other"

export function normalizeCitation(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
}

const PROVISION_RE = /\b(article|section)\s+(\d+[a-z]?)\b/i
const SCHEDULE_RE = /\b(fifth|sixth|first|second|third|fourth|seventh|eighth|ninth|tenth)\s+schedule\b/i

/** "Article 49(1)(b)" -> "article 49"; "Section 60" -> "section 60"; null when no provision key. */
export function provisionKey(value: string): string | null {
  const provision = value.match(PROVISION_RE)
  if (provision) return `${provision[1].toLowerCase()} ${provision[2].toLowerCase()}`
  const schedule = value.match(SCHEDULE_RE)
  if (schedule) return `${schedule[1].toLowerCase()} schedule`
  return null
}

export function sourceFamily(value: string): SourceFamily {
  const normalized = normalizeCitation(value)
  if (normalized.includes("constitution")) return "constitution"
  if (normalized.includes("national police service") || normalized.includes("nps act")) return "nps"
  if (normalized.includes("traffic act")) return "traffic"
  if (normalized.includes("ipoa") || normalized.includes("independent policing oversight")) return "ipoa"
  return "other"
}

/** True when two citation strings refer to the same source family + base provision. */
export function citationsMatch(a: string, b: string): boolean {
  const keyA = provisionKey(a)
  const keyB = provisionKey(b)
  if (!keyA || !keyB) return normalizeCitation(a) === normalizeCitation(b)
  return keyA === keyB && sourceFamily(a) === sourceFamily(b)
}

export function findMatchingRetrieved(
  citation: string,
  retrieved: RetrievedChunk[],
): RetrievedChunk | undefined {
  return retrieved.find((chunk) => citationsMatch(citation, chunk.citation))
}

/** True when a retrieved citation matches any expected reference (e.g. "article 49"). */
export function retrievedCitationMatchesAny(
  citation: string,
  expectedAny: string[],
): boolean {
  return expectedAny.some((expected) => {
    const expectedKey = provisionKey(expected)
    const citationKey = provisionKey(citation)
    if (expectedKey && citationKey) return expectedKey === citationKey
    return normalizeCitation(citation).includes(normalizeCitation(expected))
  })
}
