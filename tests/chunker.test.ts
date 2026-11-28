import { test } from "node:test"
import assert from "node:assert/strict"
import {
  chunkLawDocument,
  chunkerInternals,
  parseCorpusFile,
} from "@/lib/chunker"

const FRONT_MATTER = `<!--
title: Test Act (Cap. 999)
source_type: act
official_url: https://example.test/test-act
last_verified: 2026-11-28
tags: arrest, search
-->

# Test Act

#### Section 1 — Short provision

This provision is short but has enough substance to survive the minimium length filter.

#### Section 2 — Long provision

${Array.from({ length: 40 }, (_, i) => `(${i + 1}) Sub-clause ${i + 1} contains enough words to make the provision exceed the hard character cap when all sub-clauses are combined together.`).join("\n")}
`

test("parseCorpusFile extracts front matter and body", () => {
  const { meta, body } = parseCorpusFile(FRONT_MATTER)
  assert.equal(meta.title, "Test Act (Cap. 999)")
  assert.equal(meta.sourceType, "act")
  assert.equal(meta.officialUrl, "https://example.test/test-act")
  assert.equal(meta.lastVerified, "2026-11-28")
  assert.deepEqual(meta.tags, ["arrest", "search"])
  assert.match(body, /Section 1 — Short provision/)
  assert.doesNotMatch(body, /source_type:/)
})

test("parseCorpusFile rejects a missing title", () => {
  assert.throws(
    () => parseCorpusFile("<!--\nsource_type: act\n-->\n\n#### Section 1\n\nBody body body body."),
    /missing `title:`/,
  )
})

test("parseCorpusFile rejects an unknown source_type", () => {
  assert.throws(
    () =>
      parseCorpusFile(
        "<!--\ntitle: Bad\nsource_type: blog\n-->\n\n#### Section 1\n\nBody body body body.",
      ),
    /unknown source_type/,
  )
})

test("splitProvisions keys chunks by heading and drops empty headings", () => {
  const text = [
    "# Chapter One",
    "",
    "#### Article 1 — First",
    "",
    "A body long enough to be kept as a real provision.",
    "",
    "#### Article 2 — Second",
    "",
    "Another body long enough to be kept as a real provision.",
  ].join("\n")

  const provisions = chunkerInternals.splitProvisions(text)
  assert.deepEqual(
    provisions.map((p) => p.reference),
    ["Article 1 — First", "Article 2 — Second"],
  )
})

test("chunkLawDocument keeps a short provision whole (no part suffix)", () => {
  const chunks = chunkLawDocument(
    "#### Section 1 — Short\n\nA short but coherent provision with enough characters to survive.",
  )
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].sectionReference, "Section 1 — Short")
  assert.doesNotMatch(chunks[0].sectionReference, /part/)
})

test("chunkLawDocument splits an over-long provision at sub-clauses and respects the hard cap", () => {
  const chunks = chunkLawDocument(
    `#### Section 9 — Long\n\n${Array.from(
      { length: 50 },
      (_, i) =>
        `(${i + 1}) This sub-clause exists to push the provision past the hard character cap so the packer must split it into multiple retrievable parts.`,
    ).join("\n")}`,
  )

  assert.ok(chunks.length > 1, "expected the long provision to split")
  for (const chunk of chunks) {
    assert.ok(chunk.text.length <= 2400, `chunk exceeded hard cap: ${chunk.text.length}`)
  }
  assert.match(chunks[0].sectionReference, /Section 9 — Long \(part 1\/\d+\)/)
  assert.equal(chunks[0].sectionReference.includes("(part 1/"), true)
})
