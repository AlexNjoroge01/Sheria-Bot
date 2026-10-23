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
})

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
  documentText: z.string().min(50, "Document text is too short to ingest"),
})

export type SignupInput = z.infer<typeof signupSchema>
export type LoginInput = z.infer<typeof loginSchema>
export type UploadInput = z.infer<typeof uploadSchema>
