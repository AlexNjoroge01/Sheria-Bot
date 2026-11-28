import { QUESTION_CATEGORIES, type QuestionCategory } from "@/lib/validation"
import { groqChatJson, classifierModel, type UsageInfo } from "@/lib/groq"

const CLASSIFIER_MAX_TOKENS = Number(process.env.CLASSIFIER_MAX_TOKENS ?? 800)

/**
 * Classify the question (Blueprint Section 7, step 3).
 * Keyword matching first — free and instant; ask the fast Groq model only
 * when keywords can't resolve, and fall back to "general_rights" on failure
 * so a model outage never blocks an answer.
 */

const KEYWORDS: Record<Exclude<QuestionCategory, "unclear">, string[]> = {
  traffic_stop: [
    "traffic",
    "traffic_stop",
    "roadblock",
    "road block",
    "roadblock",
    "stop me at",
    "stopped by a police",
    "stopped by police",
    "spot check",
    "licence",
    "driving licence",
    "driving license",
    "driver's licence",
    "matatu",
    "boda",
    "uber",
    "taxi",
    "breathaly",
    "drunk driving",
    "dui",
    "driving",
    "vehicle",
    "car search",
    "moto",
    "barabara",
    "gari",
    "leseni",
    "nimefungwa",
    "kizuizi",
    "dereva",
  ],
  arrest: [
    "arrest",
    "arrested",
    "arreste",
    "handcuff",
    "took me to the police",
    "taken to the police",
    "police station",
    "charge me",
    "charge him",
    "charged with",
    "sijui",
    "chipewa",
    "nimekamatwa",
    "kamatwa",
    "mbaroni",
  ],
  search: [
    "search",
    "searched",
    "raid",
    "warrant",
    "rummage",
    "my phone",
    "my bag",
    "my house",
    "my car",
    "property search",
    "kuchunguza",
    "utafutaji",
  ],
  protest: [
    "protest",
    "protesting",
    "protesters",
    "demonstrat",
    "march",
    "tear gas",
    "assembl",
    "picket",
    "maandamano",
    "rally",
  ],
  detention: [
    "detain",
    "detained",
    "detention",
    "in custody",
    "lockup",
    "lock up",
    "locked up",
    "cell",
    "remand",
    "holding",
    "overnight",
    "24 hours",
    "front desk",
    "missing",
  ],
  general_rights: [
    "rights",
    "haki",
    "complain",
    "report a cop",
    "misconduct",
    "brutal",
    "beat",
    "hit me",
    "slap",
    "tortur",
    "advisory",
    "legal aid",
    "should i do",
    "what can i do",
  ],
}

/** Keyword-only pass (free, instant). Exported so the eval harness can isolate retrieval. */
export function keywordClassify(question: string): Exclude<QuestionCategory, "unclear"> | null {
  const q = question.toLowerCase()
  // Detention claims win over plain "arrested" when custody is also mentioned.
  const scores = Object.entries(KEYWORDS).map(([category, words]) => {
    let score = 0
    for (const word of words) {
      if (q.includes(word)) score += keywordCountEverywhere(q, word)
    }
    return { category: category as Exclude<QuestionCategory, "unclear">, score }
  })
  const best = scores.sort((a, b) => b.score - a.score)[0]
  return best.score > 0 ? best.category : null
}

function keywordCountEverywhere(q: string, word: string): number {
  let count = 0
  let index = q.indexOf(word)
  while (index !== -1) {
    count += 1
    index = q.indexOf(word, index + word.length)
  }
  return count
}

const CLASSIFIER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    category: {
      type: "string",
      enum: QUESTION_CATEGORIES as unknown as string[],
    },
  },
  required: ["category"],
  additionalProperties: false,
}

export async function classifyQuestion(
  question: string,
  options?: { allowLlm?: boolean; onUsage?: (info: UsageInfo) => void },
): Promise<QuestionCategory> {
  const keyword = keywordClassify(question)
  if (keyword) return keyword
  if (options?.allowLlm === false) return "general_rights"

  try {
    const result = await groqChatJson({
      messages: [
        {
          role: "system",
          content:
            "Classify the user's question about a police/legal situation in Kenya into exactly one category. " +
            "traffic_stop = traffic stops, driving, vehicles, roadblocks; arrest = being arrested; " +
            "search = searches of person/vehicle/home/phone; protest = assemblies and demonstrations; " +
            "detention = being held in custody after arrest; general_rights = anything else about one's rights; " +
            "unclear = the question is too vague, is not about a police/legal situation, or you cannot classify it confidently.",
        },
        { role: "user", content: question },
      ],
      jsonSchema: CLASSIFIER_SCHEMA,
      schemaName: "classification",
      // gpt-oss models emit hidden reasoning before the JSON — budget for it.
      maxTokens: CLASSIFIER_MAX_TOKENS,
      // The classifier run uses its own (cheap, fast) model — not the full chain.
      chainOverride: [classifierModel()],
      onUsage: options?.onUsage,
    })
    const category = result.category
    if (
      typeof category === "string" &&
      QUESTION_CATEGORIES.includes(category as QuestionCategory)
    ) {
      return category as QuestionCategory
    }
    return "unclear"
  } catch (error) {
    // A provider outage is not the same as an inconclusive question: keep the
    // system usable by falling back to general_rights rather than clarifying
    // every non-keyword question during an outage.
    console.error("[classify] falling back to general_rights:", error)
    return "general_rights"
  }
}
