import type { Answer as FullAnswer } from "@/lib/answer-schema"
import type { AskStage } from "@/lib/ask-pipeline"

/** Partial while sections stream in; complete once the done event arrives. */
export type Answer = Partial<FullAnswer>

export type ExchangeStatus = "streaming" | "complete" | "stopped" | "error"

export type ExchangeOutcome =
  | "ok"
  | "no_grounding"
  | "clarification"
  | "citation_failed"
  | "error"

export type StageTraceEntry = {
  stage: AskStage
  status: "start" | "done"
  detail?: string
  /** Client receive time, used to show a per-stage duration. */
  at: number
}

export type Exchange = {
  id: string
  question: string
  meta: { category?: string; grounded?: boolean }
  answer: Answer
  status: ExchangeStatus
  outcome?: ExchangeOutcome
  stages: StageTraceEntry[]
  error?: string
  cached?: boolean
  elapsedMs?: number
  /** True once the turn is saved to the account. */
  synced?: boolean
  createdAt: number
}

export type Conversation = {
  id: string
  /** Server id once the conversation exists in the signed-in account. */
  serverId?: string
  title: string
  createdAt: number
  updatedAt: number
  exchanges: Exchange[]
  /** Server count (used for list items before their turns are loaded). */
  turnCount?: number
  /** False for a server conversation whose turns have not been fetched yet. */
  loaded?: boolean
}

export const QUICK_SCENARIOS: {
  label: string
  question: string
  description: string
}[] = [
  {
    label: "Traffic stop",
    question:
      "The police stopped my car — what can they legally ask for, and what are my rights?",
    description: "What an officer may demand, search or seize at a roadblock.",
  },
  {
    label: "Arrest",
    question: "I have just been arrested. What are my rights at the police station?",
    description: "Silence, a lawyer, one phone call, and the 24-hour court rule.",
  },
  {
    label: "Search",
    question: "Can the police search me or my house without a warrant?",
    description: "When a search is lawful, and what you can ask before agreeing.",
  },
  {
    label: "Protest",
    question:
      "I want to join a peaceful demonstration — are my rights protected, and what can police do?",
    description: "Assembly, notification rules and limits on dispersal.",
  },
  {
    label: "Detention",
    question:
      "How long can the police keep me in custody without taking me to court?",
    description: "Custody limits, remand and what counts as unlawful detention.",
  },
  {
    label: "Something else",
    question: "",
    description: "Describe any situation involving police or the law in Kenya.",
  },
]

export const FOLLOW_UPS: Record<string, string[]> = {
  traffic_stop: [
    "Does the officer have to show me their identification?",
    "Can they search the boot of my car without my consent?",
  ],
  arrest: [
    "Can I call a lawyer from the police station?",
    "What happens if I am not taken to court within 24 hours?",
  ],
  search: [
    "Can the police search my phone without a warrant?",
    "What should I do if I refuse a search?",
  ],
  protest: [
    "Do I need a police permit to demonstrate?",
    "What are the limits on police use of force at a protest?",
  ],
  detention: [
    "What is the 24-hour rule before I see a court?",
    "How do I report an unlawful detention?",
  ],
  general_rights: [
    "What are my rights if I am arrested?",
    "How do I file a complaint with IPOA?",
  ],
  unclear: [
    "Let me describe the situation: police stopped me on the road",
    "What are my rights during an arrest?",
  ],
}

export const SECTION_LABELS: Record<string, string> = {
  situation_summary: "Your situation",
  your_rights: "Your rights",
  what_they_can_legally_do: "What the police can legally do",
  what_you_can_do: "What you can do",
  if_things_go_wrong: "If things go wrong",
  sources: "Sources",
  confidence_note: "Confidence note",
}

export function categoryLabel(category?: string): string | null {
  if (!category) return null
  return category.replaceAll("_", " ")
}

export function titleFromQuestion(question: string): string {
  const text = question.replace(/\s+/g, " ").trim()
  if (!text) return "New conversation"
  return text.length > 56 ? `${text.slice(0, 56).trimEnd()}…` : text
}

export function relativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp
  if (diff < 60_000) return "Just now"
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  })
}

export function formatDuration(ms?: number): string | null {
  if (ms === undefined || ms === null) return null
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`
  return `${(ms / 1000).toFixed(1)} s`
}

/** Plain-text version used by the copy button. */
export function formatAnswer(exchange: Exchange): string {
  const answer = exchange.answer
  const lines: string[] = [`Q: ${exchange.question}`, ""]

  if (answer.situation_summary) {
    lines.push("YOUR SITUATION", answer.situation_summary, "")
  }
  if (answer.your_rights?.length) {
    lines.push("YOUR RIGHTS")
    for (const item of answer.your_rights) {
      lines.push(`• ${item.right}`, `  Source: ${item.source}`)
    }
    lines.push("")
  }
  if (answer.what_they_can_legally_do?.length) {
    lines.push("WHAT THE POLICE CAN LEGALLY DO")
    for (const item of answer.what_they_can_legally_do) {
      lines.push(`• ${item.point}`, `  Source: ${item.source}`)
    }
    lines.push("")
  }
  if (answer.what_you_can_do?.length) {
    lines.push("WHAT YOU CAN DO")
    for (const item of answer.what_you_can_do) lines.push(`• ${item}`)
    lines.push("")
  }
  if (answer.if_things_go_wrong) {
    lines.push("IF THINGS GO WRONG", answer.if_things_go_wrong, "")
  }
  if (answer.sources?.length) {
    lines.push("SOURCES")
    for (const source of answer.sources) lines.push(`- ${source}`)
    lines.push("")
  }
  if (answer.confidence_note) {
    lines.push("CONFIDENCE NOTE", answer.confidence_note, "")
  }
  lines.push("Sheria provides legal information, not legal advice.")
  return lines.join("\n")
}

/** Markdown transcript for the export button. */
export function formatConversation(conversation: Conversation): string {
  const lines: string[] = [
    `# ${conversation.title}`,
    "",
    `_Exported from Sheria on ${new Date().toLocaleString()}. Legal information, not legal advice._`,
    "",
  ]
  for (const exchange of conversation.exchanges) {
    lines.push("---", "", `## ${exchange.question}`, "")
    const answer = exchange.answer
    if (answer.situation_summary) lines.push(answer.situation_summary, "")
    if (answer.your_rights?.length) {
      lines.push("### Your rights", "")
      for (const item of answer.your_rights) {
        lines.push(`- ${item.right} — **${item.source}**`)
      }
      lines.push("")
    }
    if (answer.what_they_can_legally_do?.length) {
      lines.push("### What the police can legally do", "")
      for (const item of answer.what_they_can_legally_do) {
        lines.push(`- ${item.point} — **${item.source}**`)
      }
      lines.push("")
    }
    if (answer.what_you_can_do?.length) {
      lines.push("### What you can do", "")
      for (const item of answer.what_you_can_do) lines.push(`- ${item}`)
      lines.push("")
    }
    if (answer.if_things_go_wrong) {
      lines.push("### If things go wrong", "", answer.if_things_go_wrong, "")
    }
    if (answer.sources?.length) {
      lines.push("### Sources", "")
      for (const source of answer.sources) lines.push(`- ${source}`)
      lines.push("")
    }
    if (answer.confidence_note) {
      lines.push("### Confidence note", "", answer.confidence_note, "")
    }
  }
  lines.push("---", "", "_Provided by Sheria — legal information, not legal advice._")
  return lines.join("\n")
}

export function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}
