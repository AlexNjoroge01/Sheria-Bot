import { getSql } from "@/lib/db"
import type { Answer } from "@/lib/answer-schema"
import type { HistoryTurn, QuestionCategory } from "@/lib/validation"

/**
 * Account-saved conversation memory (Phase 9.1).
 *
 * Every query is scoped by user_id; a conversation id alone never grants
 * access. Only the assistant-facing summary (question + situation_summary) is
 * fed back into the pipeline — not the full answer.
 */

export type ConversationOutcome =
  | "ok"
  | "no_grounding"
  | "clarification"
  | "citation_failed"
  | "error"

export type ConversationSummary = {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  turnCount: number
}

export type StoredTurn = {
  id: string
  clientTurnId: string
  question: string
  answer: Answer | null
  category: QuestionCategory | null
  outcome: ConversationOutcome
  cached: boolean
  elapsedMs: number | null
  createdAt: string
}

export type ConversationDetail = ConversationSummary & {
  turns: StoredTurn[]
}

type ConversationRow = {
  id: string
  title: string
  created_at: Date | string
  updated_at: Date | string
  turn_count?: number | string
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function summaryFromRow(row: ConversationRow, turnCount: number | string = 0): ConversationSummary {
  return {
    id: row.id,
    title: row.title,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    turnCount: Number(turnCount),
  }
}

export function titleFromQuestion(question: string): string {
  const text = question.replace(/\s+/g, " ").trim()
  if (!text) return "New conversation"
  return text.length > 56 ? `${text.slice(0, 56).trimEnd()}…` : text
}

export function memoryMaxTurns(): number {
  const parsed = Number.parseInt(process.env.MEMORY_MAX_TURNS ?? "10", 10)
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 20) : 10
}

export async function listConversations(userId: string): Promise<ConversationSummary[]> {
  const sql = getSql()
  const rows = await sql<(ConversationRow & { turn_count: number | string })[]>`
    SELECT c.id, c.title, c.created_at, c.updated_at, count(t.id)::int AS turn_count
    FROM conversations c
    LEFT JOIN conversation_turns t ON t.conversation_id = c.id
    WHERE c.user_id = ${userId}
    GROUP BY c.id
    ORDER BY c.updated_at DESC
    LIMIT 50
  `
  return rows.map((row) => summaryFromRow(row, row.turn_count))
}

export async function createConversation(
  userId: string,
  title: string,
): Promise<ConversationSummary> {
  const sql = getSql()
  const [row] = await sql<ConversationRow[]>`
    INSERT INTO conversations (user_id, title)
    VALUES (${userId}, ${title.slice(0, 120)})
    RETURNING id, title, created_at, updated_at
  `
  return summaryFromRow(row, 0)
}

export async function getConversation(
  userId: string,
  conversationId: string,
): Promise<ConversationDetail | null> {
  const sql = getSql()
  const [conversation] = await sql<ConversationRow[]>`
    SELECT id, title, created_at, updated_at
    FROM conversations
    WHERE id = ${conversationId} AND user_id = ${userId}
    LIMIT 1
  `
  if (!conversation) return null

  const turns = await sql<
    {
      id: string
      client_turn_id: string
      question: string
      answer: Answer | null
      category: QuestionCategory | null
      outcome: ConversationOutcome
      cached: boolean
      elapsed_ms: number | null
      created_at: Date | string
    }[]
  >`
    SELECT id, client_turn_id, question, answer, category, outcome,
           cached, elapsed_ms, created_at
    FROM conversation_turns
    WHERE conversation_id = ${conversationId}
    ORDER BY created_at ASC
  `

  return {
    ...summaryFromRow(conversation, turns.length),
    turns: turns.map((turn) => ({
      id: turn.id,
      clientTurnId: turn.client_turn_id,
      question: turn.question,
      answer: parseAnswer(turn.answer),
      category: turn.category,
      outcome: turn.outcome,
      cached: turn.cached,
      elapsedMs: turn.elapsed_ms,
      createdAt: iso(turn.created_at),
    })),
  }
}

/** postgres.js returns JSONB as text with this driver setup. */
function parseAnswer(value: unknown): Answer | null {
  if (value === null || value === undefined) return null
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as Answer
    } catch {
      return null
    }
  }
  if (typeof value === "object") return value as Answer
  return null
}

export async function conversationExists(
  userId: string,
  conversationId: string,
): Promise<boolean> {
  const sql = getSql()
  const [row] = await sql`
    SELECT 1 FROM conversations
    WHERE id = ${conversationId} AND user_id = ${userId}
    LIMIT 1
  `
  return Boolean(row)
}

/** Up to `MEMORY_MAX_TURNS` prior question + situation-summary pairs, oldest first. */
export async function getConversationHistory(
  userId: string,
  conversationId: string,
  maxTurns = memoryMaxTurns(),
): Promise<HistoryTurn[]> {
  const sql = getSql()
  const rows = await sql<
    { question: string; situation_summary: string | null }[]
  >`
    SELECT t.question, t.answer->>'situation_summary' AS situation_summary
    FROM conversation_turns t
    JOIN conversations c ON c.id = t.conversation_id
    WHERE t.conversation_id = ${conversationId}
      AND c.user_id = ${userId}
      AND t.answer IS NOT NULL
      AND t.outcome = 'ok'
      AND coalesce(t.answer->>'situation_summary', '') <> ''
    ORDER BY t.created_at DESC
    LIMIT ${maxTurns}
  `

  return rows.reverse().map((row) => ({
    question: String(row.question).slice(0, 500),
    situation_summary: String(row.situation_summary ?? "").slice(0, 500),
  }))
}

export async function appendTurn(
  userId: string,
  conversationId: string,
  turn: {
    clientTurnId: string
    question: string
    answer: Answer | null
    category: QuestionCategory | null
    outcome: ConversationOutcome
    cached: boolean
    elapsedMs: number | null
  },
): Promise<boolean> {
  const sql = getSql()
  const owned = await conversationExists(userId, conversationId)
  if (!owned) return false

  await sql.begin(async (tx) => {
    const answerJson = turn.answer ? tx.json(turn.answer) : null
    await tx`
      INSERT INTO conversation_turns (
        conversation_id, client_turn_id, question, answer, category,
        outcome, cached, elapsed_ms
      )
      VALUES (
        ${conversationId},
        ${turn.clientTurnId.slice(0, 120)},
        ${turn.question.slice(0, 1000)},
        ${answerJson},
        ${turn.category},
        ${turn.outcome},
        ${turn.cached},
        ${turn.elapsedMs}
      )
      ON CONFLICT (conversation_id, client_turn_id) DO NOTHING
    `
    await tx`
      UPDATE conversations SET updated_at = now()
      WHERE id = ${conversationId} AND user_id = ${userId}
    `
  })
  return true
}

export async function deleteConversation(
  userId: string,
  conversationId: string,
): Promise<boolean> {
  const sql = getSql()
  const rows = await sql`
    DELETE FROM conversations
    WHERE id = ${conversationId} AND user_id = ${userId}
    RETURNING id
  `
  return rows.length > 0
}

export async function deleteAllConversations(userId: string): Promise<void> {
  const sql = getSql()
  await sql`DELETE FROM conversations WHERE user_id = ${userId}`
}
