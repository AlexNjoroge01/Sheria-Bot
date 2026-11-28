import { existsSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { getSql } from "@/lib/db"

/**
 * Idempotent schema + migration runner.
 *
 * 1. Apply db/schema.sql (safe to re-run; CREATE ... IF NOT EXISTS).
 * 2. Apply each db/migrations/NNN_*.sql exactly once, recorded in
 *    schema_migrations, inside a transaction.
 */

const schemaPath = path.join(process.cwd(), "db", "schema.sql")
const migrationsDir = path.join(process.cwd(), "db", "migrations")

async function migrate() {
  const sql = getSql()
  const schema = readFileSync(schemaPath, "utf8")
  await sql.unsafe(schema)
  console.log("✅ Base schema applied (db/schema.sql)")

  const files = existsSync(migrationsDir)
    ? readdirSync(migrationsDir)
        .filter((file) => file.endsWith(".sql"))
        .sort()
    : []

  for (const file of files) {
    const [alreadyApplied] = await sql`
      SELECT 1 FROM schema_migrations WHERE name = ${file} LIMIT 1
    `
    if (alreadyApplied) {
      console.log(`↷ ${file} already applied`)
      continue
    }

    const migration = readFileSync(path.join(migrationsDir, file), "utf8")
    await sql.begin(async (tx) => {
      await tx.unsafe(migration)
      await tx`INSERT INTO schema_migrations (name) VALUES (${file})`
    })
    console.log(`✅ ${file}`)
  }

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
