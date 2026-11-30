"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { RiAddLine, RiChat3Line, RiCloseLine, RiDeleteBinLine, RiShieldCheckLine } from "@remixicon/react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { relativeTime, type Conversation } from "@/components/chat-types"

export function ChatSidebar({
  conversations,
  activeId,
  role,
  onSelect,
  onNew,
  onDelete,
  onClearAll,
  onClose,
}: {
  conversations: Conversation[]
  activeId: string | null
  role: "user" | "admin"
  onSelect: (id: string) => void
  onNew: () => void
  onDelete: (id: string) => void
  onClearAll: () => void
  onClose?: () => void
}) {
  const [clearArmed, setClearArmed] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)

  useEffect(() => {
    if (!clearArmed) return
    const timeout = setTimeout(() => setClearArmed(false), 4000)
    return () => clearTimeout(timeout)
  }, [clearArmed])

  useEffect(() => {
    if (!pendingDelete) return
    const timeout = setTimeout(() => setPendingDelete(null), 4000)
    return () => clearTimeout(timeout)
  }, [pendingDelete])

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-[#F1ECE4]">
      <div className="flex items-center justify-between px-5 pt-6 pb-5">
        <button
          type="button"
          onClick={onNew}
          className="flex items-center gap-2.5"
          aria-label="Sheria home — start a new conversation"
        >
          <span className="blob inline-block size-5 bg-accent" />
          <span className="font-heading text-xl tracking-wide">Sheria</span>
        </button>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="rounded-full p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground md:hidden"
          >
            <RiCloseLine className="size-5" />
          </button>
        )}
      </div>

      <div className="px-3">
        <Button
          variant="outline"
          className="w-full justify-start gap-2 rounded-full bg-card/60"
          onClick={onNew}
        >
          <RiAddLine className="size-4" /> New conversation
        </Button>
      </div>

      <div className="mt-6 flex items-baseline justify-between px-5">
        <p className="eyebrow">Recent</p>
        <span className="text-[10px] text-muted-foreground">{conversations.length}</span>
      </div>

      <nav className="mt-2 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-4">
        {conversations.length === 0 ? (
          <p className="px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            Your conversations will appear here. They are saved to your account.
          </p>
        ) : (
          <ul className="grid w-full min-w-0 gap-0.5">
            {conversations.map((conversation) => {
              const active = conversation.id === activeId
              const turnCount = Math.max(
                conversation.turnCount ?? 0,
                conversation.exchanges.length,
              )
              return (
                <li key={conversation.id} className="group relative min-w-0">
                  <button
                    type="button"
                    onClick={() => onSelect(conversation.id)}
                    className={cn(
                      "flex w-full min-w-0 items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors",
                      active
                        ? "bg-card shadow-[0_4px_18px_rgb(27_26_23/5%)]"
                        : "hover:bg-card/60",
                    )}
                  >
                    <RiChat3Line
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        active ? "text-accent" : "text-muted-foreground/70",
                      )}
                    />
                    <span className="min-w-0 flex-1 overflow-hidden pr-6">
                      <span className="line-clamp-2 text-[13px] leading-snug break-words text-foreground">
                        {conversation.title}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                        {relativeTime(conversation.updatedAt)}
                        {turnCount > 1 ? ` · ${turnCount} turns` : ""}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={
                      pendingDelete === conversation.id
                        ? `Confirm delete ${conversation.title}`
                        : `Delete ${conversation.title}`
                    }
                    title={
                      pendingDelete === conversation.id
                        ? "Click again to confirm"
                        : "Delete conversation"
                    }
                    onClick={(event) => {
                      event.stopPropagation()
                      if (pendingDelete === conversation.id) {
                        setPendingDelete(null)
                        onDelete(conversation.id)
                      } else {
                        setPendingDelete(conversation.id)
                      }
                    }}
                    className={cn(
                      "absolute top-2 right-1.5 rounded-full p-1.5 transition-all",
                      pendingDelete === conversation.id
                        ? "bg-accent/10 px-2 text-accent opacity-100"
                        : "text-muted-foreground opacity-100 hover:bg-secondary hover:text-foreground sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100",
                    )}
                  >
                    {pendingDelete === conversation.id ? (
                      <span className="text-[10px] font-medium">Confirm</span>
                    ) : (
                      <RiDeleteBinLine className="size-3.5" />
                    )}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </nav>

      <div className="min-w-0 overflow-hidden border-t border-border/70 px-4 py-4">
        {role === "admin" && (
          <Link
            href="/admin/dashboard"
            className="mb-3 flex items-center gap-2 rounded-xl px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-card/60 hover:text-foreground"
          >
            <RiShieldCheckLine className="size-3.5 text-accent" />
            Admin dashboard
          </Link>
        )}
        <p className="text-[10px] leading-relaxed break-words text-muted-foreground">
          Chats are saved to your account so you can return to them. Delete any
          conversation at any time.
        </p>
        {conversations.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (!clearArmed) {
                setClearArmed(true)
                return
              }
              setClearArmed(false)
              onClearAll()
            }}
            className={cn(
              "mt-2 text-[10px] font-medium underline-offset-2 transition-colors hover:underline",
              clearArmed ? "text-accent" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {clearArmed ? "Tap again to clear every chat" : "Clear all chats"}
          </button>
        )}
      </div>
    </div>
  )
}
