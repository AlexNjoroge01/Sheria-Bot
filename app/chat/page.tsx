import { requireUser } from "@/lib/auth"
import { ChatArea } from "@/components/chat-area"
import { UserMenu } from "@/components/user-menu"
import { DisclaimerBanner } from "@/components/disclaimer-banner"

export default async function ChatPage() {
  const user = await requireUser()

  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden">
      <div className="blob pointer-events-none absolute -top-40 -left-40 size-[28rem] bg-accent/10" />
      <div className="blob-alt pointer-events-none absolute -right-32 bottom-10 size-96 bg-[#E3A23A]/12" />

      <header className="relative z-10 mx-auto flex w-full max-w-3xl items-center justify-between px-5 pt-6">
        <div className="flex items-center gap-2.5">
          <span className="blob inline-block size-5 bg-accent" />
          <span className="font-heading text-xl tracking-wide">Sheria</span>
        </div>
        <UserMenu email={user.email} role={user.role} />
      </header>

      <main className="relative z-10">
        <ChatArea user={user} />
      </main>

      <DisclaimerBanner />
    </div>
  )
}
