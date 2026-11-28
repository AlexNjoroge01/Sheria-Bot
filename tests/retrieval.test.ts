import { test } from "node:test"
import assert from "node:assert/strict"
import {
  baseProvision,
  fuseCandidates,
  isAmbiguous,
  parseCitationHint,
  selectDiverse,
  type CandidateRow,
  type RetrievedChunk,
} from "@/lib/retrieval"

function row(id: string, sectionReference: string, similarity = 0.7): CandidateRow {
  return {
    id,
    citation: `Test Act — ${sectionReference}`,
    sectionReference,
    text: `text ${id}`,
    similarity,
    topicTags: [],
  }
}

function chunk(
  id: string,
  sectionReference: string,
  similarity = 0.7,
  rerankScore: number | null = null,
): RetrievedChunk {
  return {
    ...row(id, sectionReference, similarity),
    rrfScore: 0,
    vectorRank: null,
    textRank: null,
    citationRank: null,
    rerankScore,
  }
}

test("parseCitationHint extracts an Article reference", () => {
  const hint = parseCitationHint("Can they search my car under Article 31?")
  assert.equal(hint?.kind, "article")
  assert.equal(hint?.number, "31")
  assert.match(hint!.pattern!, /article/)
  assert.equal(hint?.sourcePattern, null)
})

test("parseCitationHint extracts a Section + source hint", () => {
  const hint = parseCitationHint("What does section 29 CPC say about arrest?")
  assert.equal(hint?.kind, "section")
  assert.equal(hint?.number, "29")
  assert.equal(hint?.sourcePattern, "%Criminal Procedure%")
})

test("parseCitationHint extracts a Cap reference", () => {
  const hint = parseCitationHint("Cap 75 arrest powers")
  assert.equal(hint?.kind, "cap")
  assert.equal(hint?.number, "75")
  assert.equal(hint?.pattern, null)
  assert.equal(hint?.sourcePattern, "%Cap. 75%")
})

test("parseCitationHint returns null without an explicit reference", () => {
  assert.equal(parseCitationHint("Can police search my car?"), null)
})

test("baseProvision strips the chunker part suffix", () => {
  assert.equal(
    baseProvision("Article 49 — Rights of arrested persons (part 2/3)"),
    "Article 49 — Rights of arrested persons",
  )
  assert.equal(
    baseProvision("Article 49 — Rights of arrested persons"),
    "Article 49 — Rights of arrested persons",
  )
})

test("RRF sums reciprocal ranks and deduplicates by chunk id", () => {
  const fused = fuseCandidates(
    [
      { field: "vectorRank", rows: [row("a", "Section 1"), row("b", "Section 2")] },
      { field: "textRank", rows: [row("b", "Section 2"), row("c", "Section 3")] },
    ],
    60,
  )

  assert.equal(fused.length, 3)
  assert.equal(fused[0].id, "b")
  assert.equal(fused[0].vectorRank, 2)
  assert.equal(fused[0].textRank, 1)
  assert.ok(fused[0].rrfScore > fused[1].rrfScore)
  assert.deepEqual(
    fused.map((chunk) => chunk.id),
    ["b", "a", "c"],
  )
})

test("a citation-shortcut row is forced into the fused set", () => {
  const fused = fuseCandidates(
    [
      { field: "vectorRank", rows: [row("a", "Section 1")] },
      { field: "citationRank", rows: [row("exact", "Article 49 — Rights")] },
    ],
    60,
  )
  const exact = fused.find((chunk) => chunk.id === "exact")
  assert.ok(exact)
  assert.equal(exact.citationRank, 1)
})

test("selectDiverse caps sibling parts in the first pass", () => {
  const candidates = [
    chunk("a1", "Article 49 — Rights (part 1/2)"),
    chunk("a2", "Article 49 — Rights (part 2/2)"),
    chunk("b", "Article 50 — Fair hearing"),
    chunk("c", "Article 51 — Detained persons"),
  ]

  assert.deepEqual(
    selectDiverse(candidates, 3, 1).map((item) => item.id),
    ["a1", "b", "c"],
  )
})

test("selectDiverse fills remaining slots from skipped siblings", () => {
  const candidates = [
    chunk("a1", "Article 49 — Rights (part 1/2)"),
    chunk("a2", "Article 49 — Rights (part 2/2)"),
    chunk("b", "Article 50 — Fair hearing"),
    chunk("c", "Article 51 — Detained persons"),
  ]

  assert.deepEqual(
    selectDiverse(candidates, 4, 1).map((item) => item.id),
    ["a1", "b", "c", "a2"],
  )
})

test("isAmbiguous always clarifies an unclear category", () => {
  assert.equal(isAmbiguous("unclear", []), true)
  assert.equal(isAmbiguous("unclear", [chunk("a", "Article 49")]), true)
})

test("isAmbiguous flags a general_rights question near the floor", () => {
  assert.equal(isAmbiguous("general_rights", [chunk("a", "Article 28", 0.627)]), true)
})

test("isAmbiguous leaves a confidently grounded general_rights question alone", () => {
  assert.equal(
    isAmbiguous("general_rights", [
      chunk("a", "Article 28", 0.7),
      chunk("b", "Article 29", 0.65),
    ]),
    false,
  )
})

test("isAmbiguous flags a near-tie between the top two general_rights chunks", () => {
  assert.equal(
    isAmbiguous("general_rights", [
      chunk("a", "Article 28", 0.7),
      chunk("b", "Article 29", 0.6995),
    ]),
    true,
  )
})

test("isAmbiguous never downgrades a specific category", () => {
  assert.equal(isAmbiguous("traffic_stop", [chunk("a", "Section 36", 0.627)]), false)
})

test("a confident reranker rescues a borderline general_rights question", () => {
  assert.equal(
    isAmbiguous("general_rights", [chunk("a", "Article 28", 0.627, 0.6)]),
    false,
  )
})
