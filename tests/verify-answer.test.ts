import { test } from "node:test"
import assert from "node:assert/strict"
import { lexicalOverlap, tokenizeForSupport, verifyAnswer } from "@/lib/verify-answer"
import type { Answer } from "@/lib/answer-schema"
import type { RetrievedChunk } from "@/lib/retrieval"

const ARTICLE_49: RetrievedChunk = {
  id: "a49",
  citation:
    "Constitution of Kenya, 2010 (Bill of Rights subset) — Article 49 — Rights of arrested persons",
  sectionReference: "Article 49 — Rights of arrested persons",
  text: "An arrested person has the right to remain silent, to be informed promptly of the reason for the arrest, and to communicate with an advocate.",
  similarity: 0.7,
  topicTags: [],
  rrfScore: 0,
  vectorRank: 1,
  textRank: null,
  citationRank: null,
  rerankScore: null,
}

const NPS_60: RetrievedChunk = {
  id: "nps60",
  citation:
    "National Police Service Act, 2011 — arrest, search, use of force — Section 60 — Power to search without warrant in special circumstances",
  sectionReference: "Section 60 — Power to search without warrant in special circumstances",
  text: "A police officer may search premises without a warrant where there are reasonable grounds to believe that something used in the commission of a crime is likely to be found there.",
  similarity: 0.68,
  topicTags: [],
  rrfScore: 0,
  vectorRank: 2,
  textRank: null,
  citationRank: null,
  rerankScore: null,
}

function answer(overrides: Partial<Answer> = {}): Answer {
  return {
    situation_summary: "You were stopped.",
    your_rights: [{ right: "You have the right to remain silent.", source: ARTICLE_49.citation }],
    what_they_can_legally_do: [],
    what_you_can_do: ["Stay calm."],
    if_things_go_wrong: "Contact IPOA.",
    sources: [ARTICLE_49.citation],
    ...overrides,
  }
}

test("tokenizeForSupport strips stopwords and stems simple suffixes", () => {
  const tokens = tokenizeForSupport("You have the right to remain silent when arrested")
  assert.ok(tokens.includes("right"))
  assert.ok(tokens.includes("remain"))
  assert.ok(tokens.includes("silent"))
  assert.ok(tokens.includes("arrest"))
  assert.ok(!tokens.includes("the"))
})

test("lexicalOverlap is high for a directly supported claim", () => {
  assert.ok(lexicalOverlap("You have the right to remain silent", ARTICLE_49.text) > 0.8)
})

test("lexicalOverlap is zero for an unrelated claim", () => {
  assert.equal(lexicalOverlap("Contract stamp duty and land transfer", ARTICLE_49.text), 0)
})

test("a fully valid answer survives unchanged", () => {
  const result = verifyAnswer(answer(), [ARTICLE_49])
  assert.equal(result.shouldRefuse, false)
  assert.equal(result.droppedClaims.length, 0)
  assert.equal(result.unsupportedSources.length, 0)
  assert.equal(result.weakClaims.length, 0)
  assert.equal(result.citationValidity, 1)
  assert.equal(result.answer.your_rights.length, 1)
  assert.deepEqual(result.answer.sources, [ARTICLE_49.citation])
})

test("a fabricated citation is dropped and can force a refusal", () => {
  const fabricated = "Constitution of Kenya, 2010 — Article 999"
  const result = verifyAnswer(
    answer({
      your_rights: [{ right: "You have a right that does not exist.", source: fabricated }],
      sources: [fabricated],
    }),
    [ARTICLE_49],
  )

  assert.equal(result.shouldRefuse, true)
  assert.equal(result.droppedClaims.length, 1)
  assert.equal(result.unsupportedSources.length, 1)
  assert.equal(result.citationValidity, 0)
  assert.equal(result.answer.your_rights.length, 0)
  assert.deepEqual(result.answer.sources, [])
})

test("partially valid answers keep supported claims and drop the rest", () => {
  const fabricated = "Constitution of Kenya, 2010 — Article 999"
  const result = verifyAnswer(
    answer({
      your_rights: [
        { right: "You have the right to remain silent.", source: ARTICLE_49.citation },
        { right: "You have a right that does not exist.", source: fabricated },
      ],
      sources: [ARTICLE_49.citation, fabricated],
    }),
    [ARTICLE_49],
  )

  assert.equal(result.shouldRefuse, false)
  assert.equal(result.droppedClaims.length, 1)
  assert.equal(result.unsupportedSources.length, 1)
  assert.equal(result.answer.your_rights.length, 1)
  assert.deepEqual(result.answer.sources, [ARTICLE_49.citation])
  assert.match(result.answer.confidence_note ?? "", /could not be verified/)
  assert.match(result.answer.confidence_note ?? "", /not found in the retrieved law/)
})

test("an unsupported source is removed even when the claim is valid", () => {
  const fabricated = "Constitution of Kenya, 2010 — Article 999"
  const result = verifyAnswer(
    answer({ sources: [ARTICLE_49.citation, fabricated] }),
    [ARTICLE_49],
  )

  assert.equal(result.shouldRefuse, false)
  assert.equal(result.unsupportedSources.length, 1)
  assert.deepEqual(result.answer.sources, [ARTICLE_49.citation])
})

test("weak lexical support is flagged but the claim is kept", () => {
  const result = verifyAnswer(
    answer({
      your_rights: [
        {
          right: "Contract stamp duty and land transfer rules apply here.",
          source: ARTICLE_49.citation,
        },
      ],
    }),
    [ARTICLE_49],
    { minOverlap: 0.99 },
  )

  assert.equal(result.shouldRefuse, false)
  assert.equal(result.droppedClaims.length, 0)
  assert.equal(result.weakClaims.length, 1)
  assert.match(result.answer.confidence_note ?? "", /weak textual overlap/)
})

test("a power claim is verified the same way as a right", () => {
  const result = verifyAnswer(
    answer({
      your_rights: [],
      what_they_can_legally_do: [
        {
          point: "Police may search premises without a warrant on reasonable grounds.",
          source: NPS_60.citation,
        },
      ],
      sources: [NPS_60.citation],
    }),
    [NPS_60],
  )

  assert.equal(result.shouldRefuse, false)
  assert.equal(result.droppedClaims.length, 0)
  assert.equal(result.answer.what_they_can_legally_do.length, 1)
  assert.equal(result.citationValidity, 1)
})

test("citation validity counts claims and sources together", () => {
  const fabricated = "Constitution of Kenya, 2010 — Article 999"
  const result = verifyAnswer(
    answer({
      your_rights: [{ right: "You have the right to remain silent.", source: ARTICLE_49.citation }],
      sources: [ARTICLE_49.citation, fabricated],
    }),
    [ARTICLE_49],
  )

  assert.equal(result.totalCitations, 3)
  assert.equal(result.validCitations, 2)
  assert.equal(result.citationValidity, 2 / 3)
})

test("a repaired verdict adds the repair note", () => {
  const result = verifyAnswer(answer(), [ARTICLE_49], { repaired: true })
  assert.equal(result.repaired, true)
  assert.match(result.answer.confidence_note ?? "", /regenerated once/)
})
