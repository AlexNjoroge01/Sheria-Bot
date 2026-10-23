import nextEnv from "@next/env"
import postgres from "postgres"

// Load Next-style .env files so scripts and the dev server share one loader.
// (CJS package — named exports are only available via the default export.)
const { loadEnvConfig } = nextEnv
loadEnvConfig(process.cwd())

declare global {
  var __sheriaSql: postgres.Sql | undefined
}

function createClient(): postgres.Sql {
  const url = process.env.DATABASE_URL
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env and add your Neon pooled connection string.",
    )
  }
  return postgres(url, {
    // Neon pooler + serverless-friendly defaults
    max: 5,
    idle_timeout: 20,
    connect_timeout: 15,
    prepare: false,
    onnotice: () => {},
  })
}

export function getSql(): postgres.Sql {
  // Reuse one client across hot reloads / route invocations.
  if (!globalThis.__sheriaSql) globalThis.__sheriaSql = createClient()
  return globalThis.__sheriaSql
}

/** pgvector expects the literal '[0.1,0.2,...]' text form. */
export function toVectorLiteral(values: number[]): string {
  return `[${values.join(",")}]`
}
