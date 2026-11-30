import type { ChatMessage, UsageInfo } from "@/lib/groq"
import { generateAnswerJson } from "@/lib/generate"
import type { HistoryTurn } from "@/lib/validation"

/**
 * Follow-up rewriting (Blueprint Phase 6, extended by Phase 9.1).
 *
 * The server may supply up to MEMORY_MAX_TURNS prior {question,
 * situation_summary} pairs from a saved conversation (the client fallback is
 * 3 turns). A short cross-provider structured call (Groq → Gemini →
 * OpenRouter) turns the follow-up into a standalone question for
 * retrieval/classification; the final answer prompt still receives the short
 * history.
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
    const response = await generateAnswerJson({
      messages: buildRewriteMessages(question, history),
      jsonSchema: REWRITE_SCHEMA,
      schemaName: "rewrite_question",
      maxTokens: REWRITE_MAX_TOKENS,
      onUsage: options?.onUsage,
    })

    const result = response.data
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
