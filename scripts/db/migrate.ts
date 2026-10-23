import { readFileSync } from "node:fs"
import path from "node:path"
import { getSql } from "@/lib/db"

const schemaPath = path.join(process.cwd(), "db", "schema.sql")

async function migrate() {
  const sql = getSql()
  const schema = readFileSync(schemaPath, "utf8")
  await sql.unsafe(schema)
  console.log("✅ Migration applied (db/schema.sql)")

  const [{ extension }] = await sql`SELECT extname AS extension FROM pg_extension WHERE extname = 'vector'`
  if (!extension) throw new Error("pgvector extension is missing — enable it in the Neon dashboard")
  const [{ table_count }] = await sql`
    SELECT count(*) AS table_count FROM information_schema.tables
    WHERE table_schema = 'public'
  `
  console.log(`pgvector enabled, ${table_count} tables in public schema`)
  await sql.end()
}

migrate().catch((error) => {
  console.error("❌ Migration failed:", error)
  process.exit(1)
})
