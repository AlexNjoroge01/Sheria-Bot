import { classifierModel, groqChatJson, type ChatMessage, type UsageInfo } from "@/lib/groq"
import type { HistoryTurn } from "@/lib/validation"

/**
 * Stateless follow-up rewriting (Blueprint Phase 6).
 *
 * The client may send up to three prior {question, situation_summary} pairs.
 * A cheap classifier-model call turns the follow-up into a standalone question
 * for retrieval/classification; the final answer prompt still receives the
 * short history. Nothing is persisted server-side.
 */

const REWRITE_MAX_TOKENS = Number(process.env.REWRITE_MAX_TOKENS ?? 200)

const REWRITE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    standalone_question: { type: "string" },
  },
  required: ["standalone_question"],
  additionalProperties: false,
}

export function buildRewriteMessages(
  question: string,
  history: HistoryTurn[],
): ChatMessage[] {
  const historyBlock = history
    .map(
      (turn, index) =>
        `${index + 1}. Question: ${turn.question}\n   Situation summary: ${turn.situation_summary}`,
    )
    .join("\n")

  return [
    {
      role: "system",
      content:
        "Rewrite the user's follow-up into a standalone question for Kenyan legal retrieval. " +
        "Preserve names, dates, article/section numbers and places. Do not answer the question. " +
        'If the follow-up is already standalone, return it unchanged. Return JSON: {"standalone_question":"..."}.',
    },
    {
      role: "user",
      content: `Previous turns (summaries only):\n${historyBlock}\n\nFollow-up: ${question}`,
    },
  ]
}

export async function rewriteQuestion(
  question: string,
  history: HistoryTurn[],
  options?: { onUsage?: (info: UsageInfo) => void },
): Promise<string> {
  if (history.length === 0) return question

  try {
    const result = await groqChatJson({
      messages: buildRewriteMessages(question, history),
      jsonSchema: REWRITE_SCHEMA,
      schemaName: "rewrite_question",
      maxTokens: REWRITE_MAX_TOKENS,
      chainOverride: [classifierModel()],
      onUsage: options?.onUsage,
    })

    const standalone =
      typeof result.standalone_question === "string" ? result.standalone_question.trim() : ""
    if (standalone.length < 3) return question
    return standalone.slice(0, 1_000)
  } catch (error) {
    // A rewrite failure must not block the follow-up: use the original text and
    // let the final prompt's history block provide context.
    console.warn(
      "[rewrite] falling back to the original follow-up:",
      error instanceof Error ? error.message.slice(0, 120) : error,
    )
    return question
  }
}
