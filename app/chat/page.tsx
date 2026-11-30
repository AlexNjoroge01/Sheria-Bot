import { requireUser } from "@/lib/auth"
import { ChatArea } from "@/components/chat-area"

export default async function ChatPage() {
  const user = await requireUser()

  return <ChatArea user={user} />
}
