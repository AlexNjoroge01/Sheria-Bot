import { test } from "node:test"
import assert from "node:assert/strict"
import {
  citationsMatch,
  findMatchingRetrieved,
  normalizeCitation,
  provisionKey,
  retrievedCitationMatchesAny,
  sourceFamily,
} from "@/lib/citations"
import type { RetrievedChunk } from "@/lib/retrieval"

const CONSTITUTION_49 =
  "Constitution of Kenya, 2010 (Bill of Rights subset) — Article 49 — Rights of arrested persons"
const NPS_60 =
  "National Police Service Act, 2011 — arrest, search, use of force — Section 60 — Power to search without warrant in special circumstances"
const IPOA_6 =
  "Independent Policing Oversight Authority Act, 2011 — complaints — Section 6 — Functions of the Authority"
const IPOA_COMPLAINTS =
  "Independent Policing Oversight Authority Act, 2011 — complaints — Receiving complaints"

function chunk(citation: string): RetrievedChunk {
  return {
    id: citation,
    citation,
    sectionReference: citation,
    text: "excerpt",
    similarity: 0.7,
    topicTags: [],
    rrfScore: 0,
    vectorRank: null,
    textRank: null,
    citationRank: null,
    rerankScore: null,
  }
}

test("normalizeCitation collapses whitespace, case and dash variants", () => {
  assert.equal(
    normalizeCitation("  Constitution  of Kenya —  Article 49  "),
    "constitution of kenya - article 49",
  )
})

test("provisionKey extracts the base provision", () => {
  assert.equal(provisionKey("Constitution — Article 49(1)(b)"), "article 49")
  assert.equal(provisionKey("NPS Act — Section 60(2)"), "section 60")
  assert.equal(provisionKey("NPS Act — Fifth Schedule, Rules 1–3"), "fifth schedule")
  assert.equal(provisionKey("Receiving complaints"), null)
})

test("sourceFamily identifies the statute", () => {
  assert.equal(sourceFamily(CONSTITUTION_49), "constitution")
  assert.equal(sourceFamily(NPS_60), "nps")
  assert.equal(sourceFamily(IPOA_6), "ipoa")
  assert.equal(sourceFamily("Traffic Act (Cap. 403) — Section 36"), "traffic")
  assert.equal(sourceFamily("Some other law"), "other")
})

test("a more specific sub-clause citation matches the retrieved chunk heading", () => {
  assert.equal(
    citationsMatch("Constitution of Kenya, 2010 — Article 49(1)(b)", CONSTITUTION_49),
    true,
  )
  assert.equal(citationsMatch("NPS Act — Section 60", NPS_60), true)
})

test("a fabricated provision does not match", () => {
  assert.equal(
    citationsMatch("Constitution of Kenya, 2010 — Article 999", CONSTITUTION_49),
    false,
  )
  assert.equal(citationsMatch("NPS Act — Section 12", NPS_60), false)
})

test("the same provision number in a different statute does not match", () => {
  assert.equal(citationsMatch("Traffic Act — Section 60", NPS_60), false)
  assert.equal(citationsMatch("Constitution — Section 6", IPOA_6), false)
})

test("a citation with no provision key only matches exactly", () => {
  assert.equal(citationsMatch("Receiving complaints", "Receiving complaints"), true)
  assert.equal(citationsMatch("Receiving complaints", IPOA_COMPLAINTS), false)
  assert.equal(citationsMatch("Receiving complaints", IPOA_6), false)
})

test("findMatchingRetrieved returns the supporting chunk", () => {
  const retrieved = [chunk(CONSTITUTION_49), chunk(NPS_60)]
  assert.equal(
    findMatchingRetrieved("Constitution of Kenya, 2010 — Article 49(1)(b)", retrieved)?.citation,
    CONSTITUTION_49,
  )
  assert.equal(findMatchingRetrieved("Constitution — Article 29", retrieved), undefined)
})

test("retrievedCitationMatchesAny uses provision keys, not substring traps", () => {
  assert.equal(retrievedCitationMatchesAny(NPS_60, ["section 60"]), true)
  assert.equal(retrievedCitationMatchesAny(NPS_60, ["section 6"]), false)
  assert.equal(retrievedCitationMatchesAny(IPOA_6, ["section 6"]), true)
  assert.equal(retrievedCitationMatchesAny(CONSTITUTION_49, ["article 49"]), true)
})
