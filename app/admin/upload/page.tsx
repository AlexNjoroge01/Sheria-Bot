"use client"

import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent } from "@/components/ui/card"

const TYPES = [
  { value: "constitution", label: "Constitution" },
  { value: "act", label: "Act" },
  { value: "standing_order", label: "Standing order" },
  { value: "other", label: "Other" },
]

type SourceRow = {
  id: string
  title: string
  source_type: string
  official_url: string | null
  last_verified_date: string | null
  chunk_count: string | number
}

export default function AdminUploadPage() {
  const [title, setTitle] = useState("")
  const [sourceType, setSourceType] = useState("act")
  const [officialUrl, setOfficialUrl] = useState("")
  const [tags, setTags] = useState("")
  const [lastVerifiedDate, setLastVerifiedDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  )
  const [documentText, setDocumentText] = useState("")
  const [pending, setPending] = useState(false)
  const [sources, setSources] = useState<SourceRow[]>([])
  const [totalChunks, setTotalChunks] = useState<number | null>(null)
  const [loaded, setLoaded] = useState(false)

  async function loadSources() {
    const res = await fetch("/api/admin/sources")
    if (res.ok) {
      const data = await res.json()
      setSources(data.sources ?? [])
      setTotalChunks(data.totalChunks ?? null)
    }
    setLoaded(true)
  }

  async function onFilePicked(file: File | undefined) {
    if (!file) return
    const text = await file.text()
    setDocumentText((old) => (old ? old : text))
    if (!title) setTitle(file.name.replace(/\.[^.]+$/, ""))
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setPending(true)
    const res = await fetch("/api/admin/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        sourceType,
        officialUrl,
        tags: tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        lastVerifiedDate,
        documentText,
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (res.ok) {
      toast.success(
        `${data.replaced ? "Replaced" : "Added"} "${data.title}" — ${data.chunks} chunks`,
      )
      loadSources()
    } else {
      toast.error(data.error ?? "Ingestion failed")
    }
    setPending(false)
  }

  return (
    <div className="grid gap-10">
      <Card>
        <CardContent className="pt-6">
          <p className="eyebrow">Add law to the corpus</p>
          <h1 className="mt-1 mb-6 font-heading text-3xl font-normal">
            Upload a document
          </h1>
          <form onSubmit={submit} className="grid gap-4">
            <div className="grid gap-2">
              <span className="eyebrow">Title (as it should be cited)</span>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Traffic Act (Cap 403)"
                required
              />
            </div>
            <div className="flex flex-wrap items-end gap-4">
              <label className="grid gap-2">
                <span className="eyebrow">Type</span>
                <select
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value)}
                  className="h-11 rounded-2xl border border-input bg-card px-4 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25"
                >
                  {TYPES.map((type) => (
                    <option key={type.value} value={type.value}>{type.label}</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-2">
                <span className="eyebrow">Last verified</span>
                <Input
                  type="date"
                  value={lastVerifiedDate}
                  onChange={(e) => setLastVerifiedDate(e.target.value)}
                  required
                />
              </label>
              <label className="grid flex-1 gap-2">
                <span className="eyebrow">Official URL (optional)</span>
                <Input
                  value={officialUrl}
                  onChange={(e) => setOfficialUrl(e.target.value)}
                  placeholder="https://www.kenyalaw.org/..."
                  type="url"
                />
              </label>
              <label className="grid gap-2">
                <span className="eyebrow">…or pick a .md/.txt file</span>
                <Input type="file" accept=".md,.txt,.text" onChange={(e) => onFilePicked(e.target.files?.[0])} />
              </label>
            </div>
            <div className="grid gap-2">
              <span className="eyebrow">Document-level topics (optional, comma-separated)</span>
              <Input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="arrest, search, detention"
              />
              <p className="text-xs text-muted-foreground">
                Each chunk also gets topics inferred from its heading and text.
              </p>
            </div>
            <div className="grid gap-2">
              <span className="eyebrow">Document text (markdown headings = citations)</span>
              <textarea
                value={documentText}
                onChange={(e) => setDocumentText(e.target.value)}
                rows={12}
                required
                placeholder={
                  "#### Section 6 — Functions of the Authority\n\nThe functions of the Authority include—\n(a) ..."
                }
                className="min-h-48 w-full rounded-2xl border border-input bg-card p-4 font-mono text-sm leading-relaxed outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25"
              />
            </div>
            <div>
              <Button type="submit" disabled={pending} className="rounded-full bg-primary px-6 py-5">
                {pending ? "Ingesting…" : "Ingest document"}
              </Button>
              <p className="mt-2 text-xs text-muted-foreground">
                Embeds the whole document first, then replaces the source with the same
                title in one transaction. A failed embedding leaves the old document
                untouched.
              </p>
            </div>
          </form>
        </CardContent>
      </Card>

      <section>
        <div className="flex items-center justify-between">
          <p className="eyebrow">Current corpus {totalChunks !== null && `· ${totalChunks} chunks`}</p>
          <Button size="sm" variant="outline" className="rounded-full" onClick={loadSources}>
            {loaded ? "Refresh" : "Show corpus"}
          </Button>
        </div>
        {loaded && (
          <ul className="mt-3 grid gap-2 text-sm">
            {sources.map((source) => (
              <li key={source.id} className="flex items-center justify-between rounded-2xl border border-border bg-card px-4 py-2.5">
                <div>
                  <span className="text-foreground">{source.title}</span>
                  <span className="ml-2 text-muted-foreground">
                    {source.source_type.replaceAll("_", " ")} · {source.chunk_count} chunks
                    {source.last_verified_date ? ` · verified ${source.last_verified_date.slice(0, 10)}` : " · not verified"}
                  </span>
                </div>
                <Button
                  size="xs"
                  variant="ghost"
                  className="rounded-full text-muted-foreground hover:text-foreground"
                  onClick={async () => {
                    const res = await fetch("/api/admin/sources", {
                      method: "DELETE",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ title: source.title }),
                    })
                    const data = await res.json().catch(() => ({}))
                    if (res.ok) {
                      toast.success(`Removed "${source.title}"`)
                      loadSources()
                    } else {
                      toast.error(data.error ?? "Delete failed")
                    }
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
            {sources.length === 0 && (
              <li className="text-muted-foreground">Corpus is empty — ingest a document first.</li>
            )}
          </ul>
        )}
      </section>
    </div>
  )
}
