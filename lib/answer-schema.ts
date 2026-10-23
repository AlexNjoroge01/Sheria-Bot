import { z } from "zod"

/**
 * Answer contract (Blueprint Section 9). Every claim carries its source
 * citation string, e.g. "Constitution of Kenya, 2010 — Article 49(1)(b)".
 * The client renders citations as badges from these exact strings.
 */
export const sourceCitationSchema = z.string().min(3)

export const rightItemSchema = z.object({
  right: z.string().min(1),
  source: sourceCitationSchema,
})

export const powerItemSchema = z.object({
  point: z.string().min(1),
  source: sourceCitationSchema,
})

export const answerSchema = z.object({
  situation_summary: z.string().min(1),
  your_rights: z.array(rightItemSchema).max(8),
  what_they_can_legally_do: z.array(powerItemSchema).max(8),
  what_you_can_do: z.array(z.string()).max(8),
  if_things_go_wrong: z.string().min(1),
  sources: z.array(sourceCitationSchema).max(12),
  confidence_note: z.string().optional(),
})

export type Answer = z.infer<typeof answerSchema>

/** Safe fallback when generation/validation fails twice (Blueprint step 9). */
export const GENERATION_FAILED_ANSWER: Answer = {
  situation_summary: "We couldn't generate a reliable answer for that question.",
  your_rights: [],
  what_they_can_legally_do: [],
  what_you_can_do: [
    "Try rephrasing your question",
    "For urgent matters, consult a lawyer or the Legal Aid Kenya helpline",
  ],
  if_things_go_wrong:
    "If this involves police misconduct, you can file a complaint with the Independent Policing Oversight Authority (IPOA).",
  sources: [],
  confidence_note:
    "The system could not produce a validated, law-grounded answer. Nothing was made up — this is a deliberate refusal, not an error in the law.",
}

/** Structured refusal when retrieval found nothing above the similarity floor. */
export function noGroundingAnswer(question: string): Answer {
  return {
    situation_summary:
      "I don't have a confident answer from the law documents I have access to for that question.",
    your_rights: [],
    what_they_can_legally_do: [],
    what_you_can_do: [
      "Try asking about a specific situation — a traffic stop, an arrest, a search, a protest, or detention",
      "The law corpus currently covers the Constitution's Bill of Rights provisions on arrest, search, protest and detention, plus Traffic Act and police conduct provisions",
    ],
    if_things_go_wrong:
      "If this involves police misconduct, you can file a complaint with the Independent Policing Oversight Authority (IPOA) — see ipoa.go.ke.",
    sources: [],
    confidence_note: `The question "${question.slice(0, 120)}" did not match the indexed law corpus closely enough to answer from the law.`,
  }
}
