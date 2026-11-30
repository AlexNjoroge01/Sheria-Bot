import { z } from "zod"

export const signupSchema = z.object({
  email: z.email("Enter a valid email address").max(200),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(100, "Password is too long"),
})

export const loginSchema = z.object({
  email: z.email("Enter a valid email address").max(200),
  password: z.string().min(1, "Enter your password").max(100),
})

export const askSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, "Ask a question so we can look up the law")
    .max(1000, "Please keep your question under 1000 characters"),
  /**
   * Saved conversation id. When present, the server loads up to
   * MEMORY_MAX_TURNS prior question/summary pairs from the account and uses
   * them as memory (the client `history` array is then ignored).
   */
  conversationId: z.uuid("Invalid conversation id").optional(),
  /**
   * Legacy/client fallback memory for the first turn, before a conversation is
   * saved: up to three prior {question, situation_summary} pairs. Never full
   * answers, never persisted server-side by this field.
   */
  history: z
    .array(
      z.object({
        question: z.string().trim().min(3).max(500, "History question is too long"),
        situation_summary: z
          .string()
          .trim()
          .max(500, "History summary is too long"),
      }),
    )
    .max(3, "At most three previous turns are allowed")
    .optional(),
})

export type HistoryTurn = {
  question: string
  situation_summary: string
}

/** Canonical question categories (Blueprint 6.2 / 13) */
export const QUESTION_CATEGORIES = [
  "traffic_stop",
  "arrest",
  "search",
  "protest",
  "detention",
  "general_rights",
  "unclear",
] as const
export type QuestionCategory = (typeof QUESTION_CATEGORIES)[number]

export const uploadSchema = z.object({
  title: z.string().trim().min(2).max(300),
  sourceType: z.enum(["constitution", "act", "standing_order", "other"]),
  officialUrl: z.url().max(500).optional().or(z.literal("")),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  lastVerifiedDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date in YYYY-MM-DD format")
    .refine((value) => {
      const date = new Date(`${value}T00:00:00Z`)
      return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
    }, "Enter a real calendar date"),
  documentText: z.string().min(50, "Document text is too short to ingest"),
})

export type SignupInput = z.infer<typeof signupSchema>
export type LoginInput = z.infer<typeof loginSchema>
export type UploadInput = z.infer<typeof uploadSchema>
