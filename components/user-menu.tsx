"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState } from "react"
import { RiLogoutBoxRLine, RiShieldCheckLine } from "@remixicon/react"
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
    <div className="flex items-center gap-1">
      <span className="mr-1 hidden text-xs text-muted-foreground lg:inline">{email}</span>
      {role === "admin" && (
        <Button asChild size="sm" variant="ghost" className="rounded-full">
          <Link href="/admin/dashboard" title="Admin dashboard">
            <RiShieldCheckLine className="text-accent" />
            <span className="hidden sm:inline">Admin</span>
          </Link>
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="rounded-full"
        onClick={logout}
        disabled={pending}
        title="Log out"
      >
        <RiLogoutBoxRLine />
        <span className="hidden sm:inline">Log out</span>
      </Button>
    </div>
  )
}
