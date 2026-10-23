import { requireAdmin } from "@/lib/auth"
import Link from "next/link"

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireAdmin()
  void user

  return (
    <div className="mx-auto max-w-5xl px-6 py-10 md:px-10">
      <header className="flex items-center justify-between pb-8">
        <div className="flex items-center gap-2.5">
          <span className="blob inline-block size-5 bg-accent" />
          <span className="font-heading text-xl">Sheria admin</span>
        </div>
        <nav className="flex items-center gap-4 text-sm">
          <Link href="/admin/dashboard" className="text-muted-foreground underline-offset-4 hover:underline hover:text-foreground">
            Dashboard
          </Link>
          <Link href="/admin/upload" className="text-muted-foreground underline-offset-4 hover:underline hover:text-foreground">
            Upload
          </Link>
          <Link href="/chat" className="text-muted-foreground underline-offset-4 hover:underline hover:text-foreground">
            ← Back to chat
          </Link>
        </nav>
      </header>
      {children}
    </div>
  )
}
