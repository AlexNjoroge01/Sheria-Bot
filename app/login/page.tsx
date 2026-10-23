import { redirect } from "next/navigation"
import { getCurrentUser } from "@/lib/auth"
import { AuthForm } from "@/components/auth-form"
import { Card } from "@/components/ui/card"

export default async function LoginPage() {
  const user = await getCurrentUser()
  if (user) redirect("/chat")

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-6">
      <div className="blob pointer-events-none absolute -top-24 -left-24 size-96 bg-accent/15" />
      <div className="blob-alt pointer-events-none absolute right-[5rem] -bottom-32 size-80 bg-[#E3A23A]/20" />
      <Card className="w-full max-w-md p-8 md:p-10">
        <div className="mb-8 flex items-center gap-2.5">
          <span className="blob inline-block size-5 bg-accent" />
          <span className="font-heading text-xl">Sheria</span>
        </div>
        <h1 className="font-heading text-4xl font-normal">Welcome back</h1>
        <p className="mt-2 mb-8 text-sm text-muted-foreground">
          Kenyan rights information, one question at a time.
        </p>
        <AuthForm mode="login" />
      </Card>
    </div>
  )
}
