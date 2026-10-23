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
    <div className="sticky bottom-0 z-0">
      <div className="mx-auto mb-4 flex max-w-3xl items-start gap-3 rounded-2xl border border-border bg-card px-5 py-3.5 text-[13px] leading-relaxed text-muted-foreground shadow-[0_8px_30px_rgb(27_26_23/6%)]">
        <p className="flex-1">
          <span className="font-medium text-foreground">Legal information, not legal advice.</span>{" "}
          For a real legal problem consult a lawyer, or contact legal aid via
          Kituo Cha Sheria or the Law Society of Kenya. Note: your question is
          processed by our systems and its models; avoid sharing more personal
          detail than you need.
        </p>
        <button
          onClick={() => {
            window.localStorage.setItem(KEY, "1")
            setDismissed(true)
          }}
          className="rounded-full p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          aria-label="Dismiss disclaimer"
        >
          <RiCloseLine className="size-4" />
        </button>
      </div>
    </div>
  )
}
