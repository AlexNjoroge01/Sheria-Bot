import nextEnv from "@next/env"
import bcrypt from "bcryptjs"
import { getSql } from "@/lib/db"

const { loadEnvConfig } = nextEnv
loadEnvConfig(process.cwd())

/**
 * One-time seed: admin account (from env, never hardcoded).
 * `pnpm db:seed` — safe to re-run: admin is upserted by email.
 */
async function seed() {
  const sql = getSql()

  const adminEmail = process.env.ADMIN_SEED_EMAIL
  const adminPassword = process.env.ADMIN_SEED_PASSWORD
  if (!adminEmail || !adminPassword) {
    throw new Error("Set ADMIN_SEED_EMAIL and ADMIN_SEED_PASSWORD in .env first")
  }
  const passwordHash = await bcrypt.hash(adminPassword, 12)

  const [admin] = await sql`
    INSERT INTO users (email, password_hash, role)
    VALUES (${adminEmail.toLowerCase()}, ${passwordHash}, 'admin')
    ON CONFLICT (email) DO UPDATE
      SET password_hash = EXCLUDED.password_hash, role = 'admin'
    RETURNING id, email, role
  `
  console.log(`👑 Admin ready: ${admin.email} (${admin.role})`)

  await sql.end()
}

seed().catch((error) => {
  console.error("❌ Seed failed:", error)
  process.exit(1)
})
