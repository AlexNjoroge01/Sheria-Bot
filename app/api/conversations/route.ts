import { requireUserApi } from "@/lib/auth"
import {
  createConversation,
  deleteAllConversations,
  listConversations,
} from "@/lib/conversations"

export const runtime = "nodejs"

/** Lists the signed-in user's saved conversations (titles + counts only). */
export async function GET() {
  const auth = await requireUserApi()
  if (auth.error) return auth.error

  const conversations = await listConversations(auth.user.id)
  return Response.json({ conversations })
}

/** Creates a saved conversation. The first turn is appended separately. */
export async function POST(request: Request) {
  const auth = await requireUserApi()
  if (auth.error) return auth.error

  const body = (await request.json().catch(() => ({}))) as { title?: unknown }
  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, 120)
      : "New conversation"

  const conversation = await createConversation(auth.user.id, title)
  return Response.json({ conversation }, { status: 201 })
}

/** Deletes every conversation for this user (cascades turns). */
export async function DELETE() {
  const auth = await requireUserApi()
  if (auth.error) return auth.error

  await deleteAllConversations(auth.user.id)
  return Response.json({ ok: true })
}
