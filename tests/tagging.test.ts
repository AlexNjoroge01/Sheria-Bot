import { test } from "node:test"
import assert from "node:assert/strict"
import { inferChunkTags, mergeTags, normalizeTag } from "@/lib/tagging"

test("normalizeTag normalises spaces, hyphens and punctuation", () => {
  assert.equal(normalizeTag(" Traffic Stop "), "traffic_stop")
  assert.equal(normalizeTag("traffic-stop"), "traffic_stop")
  assert.equal(normalizeTag("general rights!"), "general_rights")
})

test("mergeTags merges document and chunk tags without duplicates", () => {
  assert.deepEqual(
    mergeTags(["general_rights", "Arrest"], ["arrest", "search", ""]),
    ["general_rights", "arrest", "search"],
  )
})

test("Article 49 is tagged arrest and detention", () => {
  const tags = inferChunkTags(
    "Article 49 — Rights of arrested persons",
    "An arrested person has the right to remain silent. A person shall not be remanded in custody for a minor offence.",
  )
  assert.ok(tags.includes("arrest"))
  assert.ok(tags.includes("detention"))
  assert.ok(!tags.includes("search"))
})

test("an arrest warrant is not mistaken for a search provision", () => {
  const tags = inferChunkTags(
    "Section 58 — Power to arrest without a warrant",
    "A police officer may without a warrant arrest a person whom the officer suspects of a cognizable offence.",
  )
  assert.ok(tags.includes("arrest"))
  assert.ok(!tags.includes("search"))
})

test("a search provision is tagged search", () => {
  const tags = inferChunkTags(
    "Section 60 — Power to search without warrant in special circumstances",
    "The officer may enter any premises and search for and seize the thing.",
  )
  assert.ok(tags.includes("search"))
})

test("a traffic licence provision is tagged traffic_stop, not arrest", () => {
  const tags = inferChunkTags(
    "Section 36 — Production of driving licence on demand",
    "Any person driving a motor vehicle shall carry a driving licence and produce it to a police officer.",
  )
  assert.ok(tags.includes("traffic_stop"))
  assert.ok(!tags.includes("arrest"))
})

test("a provision with no specific keywords falls back to general_rights", () => {
  assert.deepEqual(inferChunkTags("Article 28 — Dignity", "Every person has inherent dignity."), [
    "general_rights",
  ])
})

test("inference is capped at three topics", () => {
  const tags = inferChunkTags(
    "Section 1 — Arrest, search, traffic, protest and detention",
    "Arrested persons, searches, vehicles, protests and detention are all mentioned here.",
  )
  assert.ok(tags.length <= 3)
})
