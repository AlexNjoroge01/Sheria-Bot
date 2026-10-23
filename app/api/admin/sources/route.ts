import { getSql } from "@/lib/db"
import { requireUserApi } from "@/lib/auth"
import { deleteDocumentByTitle } from "@/lib/ingest"

export const runtime = "nodejs"

/** Lists corpus sources + replaces (deletes) a source by title. */
export async function GET() {
  const auth = await requireUserApi()
  if (auth.error) return auth.error
  if (auth.user.role !== "admin") {
    return Response.json({ error: "Admins only" }, { status: 403 })
  }

  const sql = getSql()
  const sources = await sql`
    SELECT s.id, s.title, s.source_type, s.official_url, s.last_verified_date,
           count(c.id) AS chunk_count
    FROM law_sources s
    LEFT JOIN law_chunks c ON c.source_id = s.id
    GROUP BY s.id
    ORDER BY s.created_at DESC
  `
  const [{ total }] = await sql`SELECT count(*) AS total FROM law_chunks`
  return Response.json({ sources, totalChunks: Number(total) })
}

export async function DELETE(request: Request) {
  const auth = await requireUserApi()
  if (auth.error) return auth.error
  if (auth.user.role !== "admin") {
    return Response.json({ error: "Admins only" }, { status: 403 })
  }

  const { title } = (await request.json().catch(() => ({}))) as { title?: string }
  if (!title) return Response.json({ error: "title is required" }, { status: 400 })

  const removed = await deleteDocumentByTitle(title)
  if (!removed) return Response.json({ error: "No source found with that title" }, { status: 404 })
  return Response.json({ ok: true })
}
