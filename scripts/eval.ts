import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { getSql } from "@/lib/db"
import {
  retrieveChunks,
  MIN_SIMILARITY,
  MIN_RERANK_SCORE,
  RETRIEVE_VECTOR_K,
  RETRIEVE_TEXT_K,
  RETRIEVE_FUSED_K,
  RETRIEVE_FINAL_K,
  RETRIEVE_MAX_PER_PROVISION,
  RRF_K,
  TOPIC_TAG_BOOST,
} from "@/lib/retrieval"
import { rerankProvider } from "@/lib/rerank"
import { runAskPipeline, type RefusalReason } from "@/lib/ask-pipeline"
import { retrievedCitationMatchesAny } from "@/lib/citations"
import type { QuestionCategory } from "@/lib/validation"

/**
 * Phase 0 eval harness (Blueprint Phase 0).
 *
 *   pnpm eval                      # full pipeline (needs a valid GROQ_API_KEY)
 *   pnpm eval --retrieval-only     # retrieval + grounding only (no generation)
 *   pnpm eval --limit=5            # smoke-test the first N questions
 *   pnpm eval --delay-ms=5000      # pace requests (free-tier token budget)
 *
 * Metrics: retrieval hit@K, refusal correctness, citation validity, average
 * latency, tokens per request. Results are written to eval/results/*.json and
 * summarised in README.md.
 *
 * The harness calls the same code the route uses; it deliberately bypasses
 * HTTP auth and rate limits, and never writes question_logs (no question text
 * is persisted anywhere).
 */

type EvalQuestion = {
  id: string
  scope: "in" | "out"
  category: string
  question: string
  expectedAny: string[]
}

type EvalFile = {
  version: number
  questions: EvalQuestion[]
}

type ResultRow = {
  id: string
  scope: "in" | "out"
  question: string
  category: string
  hit: boolean | null
  refused: boolean
  refusalReason: RefusalReason
  pass: boolean
  latencyMs: number
  tokens: number | null
  citations: { total: number; valid: number } | null
  topSimilarity: number | null
  retrieved: Array<{ citation: string; similarity: number }>
  error?: string
}

const args = process.argv.slice(2)
const retrievalOnly = args.includes("--retrieval-only")
const limitArg = args.find((arg) => arg.startsWith("--limit="))
const limit = limitArg ? Number(limitArg.split("=")[1]) : undefined
const delayArg = args.find((arg) => arg.startsWith("--delay-ms="))
const delayMs = Number(delayArg?.split("=")[1] ?? process.env.EVAL_DELAY_MS ?? 0)

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function percent(numerator: number, denominator: number): number {
  if (denominator === 0) return 0
  return Math.round((numerator / denominator) * 1000) / 10
}

function average(values: number[]): number {
  if (values.length === 0) return 0
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10
}

async function corpusStats(): Promise<{ sources: number; chunks: number }> {
  const sql = getSql()
  const [sources] = await sql`SELECT count(*)::int AS count FROM law_sources`
  const [chunks] = await sql`SELECT count(*)::int AS count FROM law_chunks`
  return { sources: sources.count, chunks: chunks.count }
}

async function runRetrievalOnly(question: EvalQuestion): Promise<ResultRow> {
  // Use the golden-set label rather than the keyword classifier so this mode
  // isolates retrieval quality. Out-of-scope labels use "unclear".
  const category = (
    question.category === "unclear" ? "general_rights" : question.category
  ) as QuestionCategory
  const started = performance.now()
  const { chunks, candidates } = await retrieveChunks(question.question, category)
  const latencyMs = Math.round(performance.now() - started)
  const refused = chunks.length === 0
  const hit =
    question.scope === "in"
      ? chunks.some((chunk) => retrievedCitationMatchesAny(chunk.citation, question.expectedAny))
      : null
  const pass =
    question.scope === "in" ? Boolean(hit) && !refused : refused

  return {
    id: question.id,
    scope: question.scope,
    question: question.question,
    category,
    hit,
    refused,
    refusalReason: refused ? "no_grounding" : null,
    pass,
    latencyMs,
    tokens: null,
    citations: null,
    topSimilarity: candidates.length
      ? Math.max(...candidates.map((chunk) => chunk.similarity))
      : null,
    retrieved: candidates.map((chunk) => ({
      citation: chunk.citation,
      similarity: Math.round(chunk.similarity * 1000) / 1000,
    })),
  }
}

async function runFull(question: EvalQuestion): Promise<ResultRow> {
  const { diagnostics } = await runAskPipeline(question.question, {
    logQuestion: false,
    useCache: false,
  })
  const hit =
    question.scope === "in"
      ? diagnostics.groundedRetrieved.some((chunk) =>
          retrievedCitationMatchesAny(chunk.citation, question.expectedAny),
        )
      : null
  const pass =
    question.scope === "in"
      ? !diagnostics.refused && Boolean(hit)
      : diagnostics.refusalReason === "no_grounding" ||
        diagnostics.refusalReason === "unclear" ||
        diagnostics.refusalReason === "citation_failed"

  let citations: ResultRow["citations"] = null
  if (diagnostics.citationVerification) {
    citations = {
      total: diagnostics.citationVerification.totalCitations,
      valid: diagnostics.citationVerification.validCitations,
    }
  }

  return {
    id: question.id,
    scope: question.scope,
    question: question.question,
    category: diagnostics.category,
    hit,
    refused: diagnostics.refused,
    refusalReason: diagnostics.refusalReason,
    pass,
    latencyMs: diagnostics.timings.totalMs,
    tokens: diagnostics.usage.totalTokens,
    citations,
    topSimilarity: diagnostics.retrieved.length
      ? Math.max(...diagnostics.retrieved.map((chunk) => chunk.similarity))
      : null,
    retrieved: diagnostics.retrieved.map((chunk) => ({
      citation: chunk.citation,
      similarity: Math.round(chunk.similarity * 1000) / 1000,
    })),
  }
}

function printRow(row: ResultRow): void {
  const status = row.pass ? "PASS" : "FAIL"
  const hit = row.scope === "in" ? (row.hit ? "hit" : "miss") : "n/a"
  const grounding = row.refused ? "refused" : "grounded"
  const top = row.topSimilarity === null ? "-" : row.topSimilarity.toFixed(3)
  console.log(
    `  ${status.padEnd(4)} ${row.id.padEnd(22)} ${row.scope.padEnd(3)} ${hit.padEnd(4)} ${grounding.padEnd(8)} top=${top.padStart(6)} ${String(row.latencyMs).padStart(5)}ms`,
  )
}

async function main(): Promise<void> {
  const file = readFileSync(path.join(process.cwd(), "eval", "questions.json"), "utf8")
  const parsed = JSON.parse(file) as EvalFile
  const questions = limit ? parsed.questions.slice(0, limit) : parsed.questions

  if (!retrievalOnly && !process.env.GROQ_API_KEY) {
    throw new Error("Full eval needs GROQ_API_KEY. Use --retrieval-only to measure retrieval/grounding now.")
  }

  const corpus = await corpusStats()
  const mode = retrievalOnly ? "retrieval-only" : "full"
  console.log(`Sheria eval — ${mode}`)
  console.log(`Corpus: ${corpus.sources} sources / ${corpus.chunks} chunks`)
  console.log(
    `Config: vectorK=${RETRIEVE_VECTOR_K} textK=${RETRIEVE_TEXT_K} fusedK=${RETRIEVE_FUSED_K} finalK=${RETRIEVE_FINAL_K} rrfK=${RRF_K}`,
  )
  console.log(
    `        minSim=${MIN_SIMILARITY} minRerank=${MIN_RERANK_SCORE} rerank=${rerankProvider()} maxPerProvision=${RETRIEVE_MAX_PER_PROVISION}`,
  )
  console.log("")

  const results: ResultRow[] = []
  for (const question of questions) {
    try {
      const row = retrievalOnly ? await runRetrievalOnly(question) : await runFull(question)
      results.push(row)
      printRow(row)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      results.push({
        id: question.id,
        scope: question.scope,
        question: question.question,
        category: question.category,
        hit: null,
        refused: false,
        refusalReason: "pipeline_error",
        pass: false,
        latencyMs: 0,
        tokens: null,
        citations: null,
        topSimilarity: null,
        retrieved: [],
        error: message,
      })
      console.log(`  FAIL ${question.id.padEnd(22)} error: ${message.slice(0, 120)}`)
    }
    if (delayMs > 0) await sleep(delayMs)
  }

  const inScope = results.filter((row) => row.scope === "in")
  const outOfScope = results.filter((row) => row.scope === "out")
  const passed = results.filter((row) => row.pass).length
  const hits = inScope.filter((row) => row.hit).length
  const correctRefusal = results.filter((row) =>
    row.scope === "out"
      ? row.refusalReason === "no_grounding" ||
        row.refusalReason === "unclear" ||
        row.refusalReason === "citation_failed"
      : !row.refused,
  ).length
  const citationTotals = results.reduce(
    (acc, row) => {
      if (!row.citations) return acc
      acc.total += row.citations.total
      acc.valid += row.citations.valid
      return acc
    },
    { total: 0, valid: 0 },
  )
  const tokenRows = results.filter((row) => row.tokens !== null)
  const totalTokens = tokenRows.reduce((sum, row) => sum + (row.tokens ?? 0), 0)
  const avgTokens =
    tokenRows.length > 0 ? Math.round((totalTokens / tokenRows.length) * 10) / 10 : null

  const summary = {
    mode,
    generatedAt: new Date().toISOString(),
    corpus,
    config: {
      retrieveVectorK: RETRIEVE_VECTOR_K,
      retrieveTextK: RETRIEVE_TEXT_K,
      retrieveFusedK: RETRIEVE_FUSED_K,
      retrieveFinalK: RETRIEVE_FINAL_K,
      retrieveMaxPerProvision: RETRIEVE_MAX_PER_PROVISION,
      rrfK: RRF_K,
      minSimilarity: MIN_SIMILARITY,
      minRerankScore: MIN_RERANK_SCORE,
      rerankProvider: rerankProvider(),
      citationSupportMinOverlap: Number(process.env.CITATION_SUPPORT_MIN_OVERLAP ?? 0.15),
      citationRepairEnabled: process.env.CITATION_REPAIR_ENABLED !== "false",
      topicTagBoost: TOPIC_TAG_BOOST,
      chatModelPrimary: process.env.CHAT_MODEL_PRIMARY ?? "openai/gpt-oss-120b",
      chatModelFallbacks: process.env.CHAT_MODEL_FALLBACKS ?? "openai/gpt-oss-20b",
      classifierModel: process.env.CLASSIFIER_MODEL ?? "openai/gpt-oss-20b",
      embeddingModel: process.env.EMBEDDING_MODEL ?? "gemini-embedding-001",
      embeddingDim: Number(process.env.EMBEDDING_DIM ?? 768),
    },
    totals: {
      questions: results.length,
      inScope: inScope.length,
      outOfScope: outOfScope.length,
      passed,
    },
    metrics: {
      passRate: percent(passed, results.length),
      inScopePassRate: percent(inScope.filter((row) => row.pass).length, inScope.length),
      refusalCorrectness: percent(correctRefusal, results.length),
      outOfScopeRefusalRate: percent(outOfScope.filter((row) => row.refused).length, outOfScope.length),
      retrievalHitRate: percent(hits, inScope.length),
      citationValidity:
        citationTotals.total > 0 ? percent(citationTotals.valid, citationTotals.total) : null,
      avgLatencyMs: average(results.filter((row) => !row.error).map((row) => row.latencyMs)),
      avgTokensPerRequest: avgTokens,
      totalTokens,
    },
    results,
  }

  console.log("")
  console.log("Summary")
  console.log(`  pass rate              ${summary.metrics.passRate}% (${passed}/${results.length})`)
  console.log(`  in-scope pass           ${summary.metrics.inScopePassRate}%`)
  console.log(`  retrieval hit@${RETRIEVE_FINAL_K}         ${summary.metrics.retrievalHitRate}% (${hits}/${inScope.length})`)
  console.log(`  refusal correctness     ${summary.metrics.refusalCorrectness}%`)
  console.log(`  out-of-scope refusals   ${summary.metrics.outOfScopeRefusalRate}%`)
  console.log(
    `  citation validity       ${summary.metrics.citationValidity === null ? "n/a (" + mode + ")" : summary.metrics.citationValidity + "%"}`,
  )
  console.log(`  avg latency             ${summary.metrics.avgLatencyMs}ms`)
  console.log(
    `  avg tokens/request      ${summary.metrics.avgTokensPerRequest === null ? "n/a (" + mode + ")" : summary.metrics.avgTokensPerRequest}`,
  )

  const failures = results.filter((row) => !row.pass)
  if (failures.length > 0) {
    console.log("")
    console.log(`Failures (${failures.length})`)
    for (const row of failures) {
      console.log(`  - ${row.id}: ${row.question}`)
      if (row.scope === "in") {
        console.log(`      hit=${row.hit ?? "n/a"} refused=${row.refused}`)
        console.log(
          `      top retrieved: ${row.retrieved
            .slice(0, 3)
            .map((chunk) => `${chunk.similarity.toFixed(3)} ${chunk.citation}`)
            .join(" | ")}`,
        )
      } else {
        console.log(`      expected refusal, got grounded (top=${row.topSimilarity?.toFixed(3) ?? "n/a"})`)
        console.log(
          `      top retrieved: ${row.retrieved
            .slice(0, 3)
            .map((chunk) => `${chunk.similarity.toFixed(3)} ${chunk.citation}`)
            .join(" | ")}`,
        )
      }
    }
  }

  const resultsDir = path.join(process.cwd(), "eval", "results")
  mkdirSync(resultsDir, { recursive: true })
  const stamp = summary.generatedAt.replace(/[:.]/g, "-")
  const resultsPath = path.join(resultsDir, `${stamp}-${mode}.json`)
  writeFileSync(resultsPath, JSON.stringify(summary, null, 2))
  if (!limit) {
    writeFileSync(path.join(process.cwd(), "eval", "latest.json"), JSON.stringify(summary, null, 2))
  }
  console.log("")
  console.log(
    `Wrote ${path.relative(process.cwd(), resultsPath)}${limit ? "" : " and eval/latest.json"}`,
  )
  await getSql().end()
}

main().catch((error) => {
  console.error("Eval failed:", error instanceof Error ? error.message : error)
  process.exit(1)
})
