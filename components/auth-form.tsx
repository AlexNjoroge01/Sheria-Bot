"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

type Mode = "login" | "signup"

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter()
  const [pending, setPending] = useState(false)

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    const form = new FormData(event.currentTarget)
    const body = Object.fromEntries(form.entries())

    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? "That didn't work. Try again.")
        setPending(false)
        return
      }
      toast.success(mode === "login" ? "Welcome back" : "Account created")
      const next = new URLSearchParams(window.location.search).get("next") ?? "/chat"
      router.push(next.startsWith("/") ? next : "/chat")
      router.refresh()
    } catch {
      toast.error("Network error — please try again.")
      setPending(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5">
      <label className="grid gap-2">
        <span className="eyebrow">Email</span>
        <Input name="email" type="email" required placeholder="you@example.com" autoComplete="email" />
      </label>
      <label className="grid gap-2">
        <span className="eyebrow">Password</span>
        <Input
          name="password"
          type="password"
          required
          minLength={mode === "signup" ? 8 : undefined}
          placeholder={mode === "signup" ? "At least 8 characters" : "••••••••"}
          autoComplete={mode === "signup" ? "new-password" : "current-password"}
        />
      </label>
      <Button type="submit" size="lg" disabled={pending} className="mt-2 rounded-full bg-primary py-6 text-base">
        {pending ? "…" : mode === "login" ? "Sign in" : "Create account"}
      </Button>
      <p className="text-center text-sm text-muted-foreground">
        {mode === "login" ? (
          <>
            New here?{" "}
            <Link href="/signup" className="text-foreground underline-offset-4 hover:underline">
              Create an account
            </Link>
          </>
        ) : (
          <>
            Already invited?{" "}
            <Link href="/login" className="text-foreground underline-offset-4 hover:underline">
              Sign in
            </Link>
          </>
        )}
      </p>
    </form>
  )
}
