import { requireUserApi } from "@/lib/auth"
import { deleteConversation, getConversation } from "@/lib/conversations"

export const runtime = "nodejs"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Full conversation with turns, scoped to the signed-in user. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUserApi()
  if (auth.error) return auth.error

  const { id } = await params
  if (!UUID_RE.test(id)) return Response.json({ error: "Invalid conversation id" }, { status: 400 })

  const conversation = await getConversation(auth.user.id, id)
  if (!conversation) return Response.json({ error: "Conversation not found" }, { status: 404 })
  return Response.json({ conversation })
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUserApi()
  if (auth.error) return auth.error

  const { id } = await params
  if (!UUID_RE.test(id)) return Response.json({ error: "Invalid conversation id" }, { status: 400 })

  const removed = await deleteConversation(auth.user.id, id)
  if (!removed) return Response.json({ error: "Conversation not found" }, { status: 404 })
  return Response.json({ ok: true })
}
