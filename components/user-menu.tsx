"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"
import { Button } from "@/components/ui/button"

export function UserMenu({ email, role }: { email: string; role: "user" | "admin" }) {
  const router = useRouter()
  const [pending, setPending] = useState(false)

  async function logout() {
    setPending(true)
    await fetch("/api/auth/logout", { method: "POST" })
    router.push("/login")
    router.refresh()
  }

  return (
    <div className="flex items-center gap-2">
      <span className="hidden text-sm text-muted-foreground sm:inline">{email}</span>
      {role === "admin" && (
        <Button asChild size="sm" className="rounded-full" variant="outline">
          <a href="/admin/dashboard">Admin</a>
        </Button>
      )}
      <Button size="sm" variant="outline" className="rounded-full" onClick={logout} disabled={pending}>
        Log out
      </Button>
    </div>
  )
}
