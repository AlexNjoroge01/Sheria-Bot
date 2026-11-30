"use client"

import { useEffect, useState } from "react"
import { RiCloseLine } from "@remixicon/react"

const KEY = "sheria_disclaimer_dismissed_v1"

export function DisclaimerBanner() {
  const [dismissed, setDismissed] = useState(true)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time localStorage sync on mount
    setDismissed(window.localStorage.getItem(KEY) === "1")
  }, [])

  if (dismissed) return null

  return (
    <div className="mb-2 flex items-start gap-2 rounded-2xl border border-border/70 bg-card/80 px-3.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
      <p className="flex-1">
        <span className="font-medium text-foreground">Legal information, not legal advice.</span>{" "}
        Chats are saved to your account so you can return to them — delete any
        conversation from the sidebar. Your question is processed by our models and
        providers, so avoid sharing more personal detail than you need. For a real
        legal problem consult a lawyer or legal aid (Kituo Cha Sheria, LSK).
      </p>
      <button
        type="button"
        onClick={() => {
          window.localStorage.setItem(KEY, "1")
          setDismissed(true)
        }}
        className="rounded-full p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        aria-label="Dismiss disclaimer"
      >
        <RiCloseLine className="size-3.5" />
      </button>
    </div>
  )
}
