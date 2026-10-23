import { redirect } from "next/navigation"
import { getCurrentUser } from "@/lib/auth"
import { AuthForm } from "@/components/auth-form"
import { Card } from "@/components/ui/card"

export default async function SignupPage() {
  const user = await getCurrentUser()
  if (user) redirect("/chat")

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-6">
      <div className="blob pointer-events-none absolute -top-24 -right-24 size-96 bg-accent/15" />
      <div className="blob-alt pointer-events-none absolute left-[4rem] -bottom-32 size-72 bg-[#E3A23A]/20" />
      <Card className="w-full max-w-md p-8 md:p-10">
        <div className="mb-8 flex items-center gap-2.5">
          <span className="blob inline-block size-5 bg-accent" />
          <span className="font-heading text-xl">Sheria</span>
        </div>
        <h1 className="font-heading text-4xl font-normal">Create your account</h1>
        <p className="mt-2 mb-8 text-sm text-muted-foreground">
          Sign up with just an email and a password to start asking.
        </p>
        <AuthForm mode="signup" />
      </Card>
    </div>
  )
}
