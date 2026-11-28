import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { getSql } from "@/lib/db"
import { ingestDocument } from "@/lib/ingest"
import { parseCorpusFile } from "@/lib/chunker"

/**
 * Bulk corpus ingestion (Blueprint 6.3). Reads every corpus/*.md file —
 * chunk, embed, insert. Re-running re-ingests replace-by-title.
 *
 * Spot-check (step 6): run `pnpm ingest --check` to print 10 random chunks
 * with their citations for manual verification against the source.
 */

const checkOnly = process.argv.includes("--check")

async function main() {
  const sql = getSql()

  if (checkOnly) {
    const rows = await sql`
      SELECT c.section_reference, c.chunk_text, s.title
      FROM law_chunks c JOIN law_sources s ON s.id = c.source_id
      ORDER BY random() LIMIT 10
    `
    for (const row of rows) {
      console.log(`${row.title} · ${row.section_reference}\n  ${row.chunk_text.slice(0, 200)}…\n`)
    }
    await sql.end()
    return
  }

  const dir = path.join(process.cwd(), "corpus")
  const files = readdirSync(dir).filter((f) => f.endsWith(".md"))
  if (files.length === 0) throw new Error("No corpus/*.md files found")

  for (const file of files) {
    const raw = readFileSync(path.join(dir, file), "utf8")
    const { meta, body } = parseCorpusFile(raw)

    // ingestDocument embeds first, then replaces by title in one transaction,
    // so a failed embedding never deletes the existing document.
    const result = await ingestDocument({
      title: meta.title,
      sourceType: meta.sourceType,
      officialUrl: meta.officialUrl,
      lastVerifiedDate: meta.lastVerified,
      corpusVersion: meta.corpusVersion ?? meta.lastVerified,
      text: body,
      tags: meta.tags,
    })
    console.log(
      `📄 ${result.title} → ${result.chunks} chunks${result.replaced ? " (replaced)" : ""}`,
    )
    for (const check of result.spotChecks) console.log(`   ✓ ${check}`)
  }

  const [{ count }] = await sql`SELECT count(*) AS count FROM law_chunks`
  const [{ sources }] = await sql`SELECT count(*) AS sources FROM law_sources`
  console.log(`Total: ${sources} sources / ${count} law_chunks in DB`)
  await sql.end()
}

main().catch((error) => {
  console.error("❌ Ingestion failed:", error)
  process.exit(1)
})
