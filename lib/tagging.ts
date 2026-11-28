/**
 * Per-chunk topic tagging (Blueprint Phase 1).
 *
 * A single legal provision can cover several topics, and a document-level tag
 * is too coarse to boost the right chunk. This module infers topics from the
 * provision heading + body, then merges them with any document-level tags.
 * Tags are only used as a soft retrieval boost, never as a hard filter.
 */

export const CHUNK_TOPICS = [
  "arrest",
  "search",
  "traffic_stop",
  "protest",
  "detention",
  "complaint",
  "general_rights",
] as const

export type ChunkTopic = (typeof CHUNK_TOPICS)[number]

type SpecificTopic = Exclude<ChunkTopic, "general_rights">

const TOPIC_KEYWORDS: Record<SpecificTopic, string[]> = {
  arrest: [
    "arrest",
    "arrested",
    "arresting",
    "handcuff",
    "handcuffed",
    "charged",
    "charged with",
    "bail",
    "bond",
    "warrant of arrest",
  ],
  search: [
    "search",
    "searched",
    "searching",
    "search warrant",
    "warrant to search",
    "seize",
    "seized",
    "seizure",
    "premises",
    "rummage",
    "inspect",
    "enter premises",
  ],
  traffic_stop: [
    "traffic",
    "roadblock",
    "road block",
    "licence",
    "license",
    "driving",
    "driver",
    "vehicle",
    "motor vehicle",
    "motorcycle",
    "matatu",
    "boda",
    "psv",
    "accident",
    "helmet",
    "reflector",
  ],
  protest: [
    "protest",
    "protesting",
    "assembly",
    "assemble",
    "demonstration",
    "demonstrate",
    "picket",
    "petition",
    "public order",
    "tear gas",
    "rally",
    "maandamano",
  ],
  detention: [
    "detain",
    "detained",
    "detention",
    "custody",
    "remand",
    "lock-up",
    "locked up",
    "holding cell",
    "police cell",
    "24 hours",
    "twenty-four hours",
    "brought before a court",
  ],
  complaint: [
    "ipoa",
    "complaint",
    "complain",
    "misconduct",
    "oversight",
    "internal affairs",
    "disciplinary",
    "brutality",
    "torture",
  ],
}

const MAX_INFERRED_TOPICS = 3

/** Lowercases, trims and normalises spaces/hyphens to underscores. */
export function normalizeTag(tag: string): string {
  return tag
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function countOccurrences(text: string, term: string): number {
  const matches = text.match(new RegExp(`\\b${escapeRegExp(term)}\\b`, "g"))
  return matches?.length ?? 0
}

/**
 * Infers up to three specific topics from a provision. Falls back to
 * `general_rights` when nothing specific matches, so every chunk has at least
 * one usable tag.
 */
export function inferChunkTags(heading: string, body: string): ChunkTopic[] {
  const text = `${heading}\n${body}`.toLowerCase()
  const scored = (Object.entries(TOPIC_KEYWORDS) as Array<[SpecificTopic, string[]]>)
    .map(([topic, terms]) => ({
      topic,
      score: terms.reduce((total, term) => total + countOccurrences(text, term), 0),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_INFERRED_TOPICS)

  if (scored.length === 0) return ["general_rights"]
  return scored.map((entry) => entry.topic)
}

/** Merges tag groups, normalises them, and removes duplicates. */
export function mergeTags(...groups: Array<string[] | undefined>): string[] {
  const merged = new Set<string>()
  for (const group of groups) {
    for (const tag of group ?? []) {
      const normalized = normalizeTag(tag)
      if (normalized) merged.add(normalized)
    }
  }
  return Array.from(merged)
}
