import { requireAdminApi } from "@/lib/auth"
import { uploadSchema } from "@/lib/validation"
import { ingestDocument } from "@/lib/ingest"

export const runtime = "nodejs"
export const maxDuration = 120

/**
 * Admin document upload (Blueprint Section 12): runs the exact same pipeline
 * as the offline CLI ingest — chunk → embed → insert, atomic per document.
 */
export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if (auth.error) return auth.error

  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 })
  }

  const parsed = uploadSchema.safeParse(payload)
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid upload" },
      { status: 400 },
    )
  }
  const { title, sourceType, officialUrl, tags, lastVerifiedDate, documentText } = parsed.data

  try {
    const result = await ingestDocument({
      title,
      sourceType,
      officialUrl: officialUrl || null,
      tags,
      lastVerifiedDate,
      corpusVersion: new Date().toISOString(),
      text: documentText,
    })
    return Response.json({
      title: result.title,
      chunks: result.chunks,
      replaced: result.replaced,
      spotChecks: result.spotChecks,
    })
  } catch (error) {
    console.error("[admin/upload]", error)
    return Response.json(
      { error: error instanceof Error ? error.message : "Ingestion failed" },
      { status: 500 },
    )
  }
}
