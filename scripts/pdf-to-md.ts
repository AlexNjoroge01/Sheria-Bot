/**
 * Phase 1: PDF → reviewed-markdown draft converter (offline CLI).
 *
 *   pnpm pdf:convert
 *   pnpm pdf:convert --file="Traffic Act CAP 403.pdf"
 *   pnpm pdf:convert --dry-run
 *   pnpm pdf:convert --force
 *
 * Input:  corpus-pdf/*.pdf + optional corpus-pdf/manifest.json
 * Output: corpus/drafts/*.md  (DRAFTS — never ingested automatically)
 *
 * The app ingest CLI only reads top-level corpus/*.md, so drafts cannot reach
 * the live chat UI until a human reviews them and moves them into corpus/.
 *
 * What it does:
 *  - extracts text page-by-page with unpdf (no network calls, no scraping)
 *  - strips repeated headers/footers and page numbers
 *  - fixes common OCR artefacts, curly quotes and line-end hyphenation
 *  - detects Article N / Section N / Part / Chapter / Schedule headings
 *  - uses the document's table of contents to recover clean provision titles
 *  - writes front matter and one markdown heading per provision
 *  - prints a per-file review report (counts, longest, gaps, suspicious text)
 *
 * It does not write to Postgres.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { extractText, getDocumentProxy } from "unpdf"
import { mergeTags } from "@/lib/tagging"

type SourceType = "constitution" | "act" | "standing_order" | "other"

type ManifestEntry = {
  title?: string
  source_type?: SourceType
  official_url?: string
  last_verified?: string
  tags?: string[]
  notes?: string
}

type Manifest = Record<string, ManifestEntry>

type Provision = {
  reference: string
  body: string[]
}

type Report = {
  file: string
  output: string
  pages: number
  startPage: number
  provisionCount: number
  tocTitles: number
  emptyBodies: number
  duplicates: string[]
  mergedDuplicates: string[]
  possibleGaps: string[]
  longest: { reference: string; chars: number } | null
  shortest: { reference: string; chars: number } | null
  suspicious: string[]
  firstReferences: string[]
  unmatchedToc: string[]
}

type Meta = {
  title: string
  sourceType: SourceType
  officialUrl: string | null
  lastVerified: string | null
  corpusVersion: string
  tags: string[]
  file: string
}

const args = process.argv.slice(2)
const force = args.includes("--force")
const dryRun = args.includes("--dry-run")
const fileArg = args.find((arg) => arg.startsWith("--file="))?.split("=").slice(1).join("=")
const outDirArg = args.find((arg) => arg.startsWith("--out-dir="))?.split("=").slice(1).join("=")
const manifestArg = args.find((arg) => arg.startsWith("--manifest="))?.split("=").slice(1).join("=")

const inputDir = path.join(process.cwd(), "corpus-pdf")
const outDir = path.resolve(process.cwd(), outDirArg ?? path.join("corpus", "drafts"))
const manifestPath = path.resolve(
  process.cwd(),
  manifestArg ?? path.join("corpus-pdf", "manifest.json"),
)
const today = new Date().toISOString().slice(0, 10)

const COMPOUND_PREFIXES = new Set([
  "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
  "self", "non", "pre", "post", "anti", "co", "re", "sub", "inter", "multi",
  "semi", "quasi", "ex", "vice", "well", "ill", "long", "short", "full", "half",
  "part", "cross", "counter", "over", "under", "out", "up", "down", "off", "on",
  "by", "in",
])

const ORDINALS =
  "FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH|ELEVENTH|TWELFTH"

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
}

function titleCase(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b([a-z])/g, (_, letter: string) => letter.toUpperCase())
    .replace(/\b(Of|The|And|In|On|For|To|A|An)\b/g, (word) => word.toLowerCase())
    .replace(/^([a-z])/, (letter) => letter.toUpperCase())
}

function inferTitle(file: string): string {
  const base = path.basename(file, path.extname(file))
  const normalized = base.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim()

  if (/constitution/i.test(normalized)) return "Constitution of Kenya, 2010"
  if (/national police service|nps act/i.test(normalized)) {
    return "National Police Service Act, 2011"
  }
  if (/traffic/i.test(normalized)) return "Traffic Act (Cap. 403)"
  if (/criminal procedure/i.test(normalized)) {
    return "Criminal Procedure Code Act (Cap. 75)"
  }
  return titleCase(normalized)
}

function inferSourceType(title: string): SourceType {
  if (/constitution/i.test(title)) return "constitution"
  if (/standing order/i.test(title)) return "standing_order"
  if (/act|code|cap\./i.test(title)) return "act"
  return "other"
}

function inferTags(title: string): string[] {
  if (/traffic/i.test(title)) return ["traffic_stop"]
  return ["general_rights"]
}

/** Removes BOM/control chars, ligatures, curly quotes and OCR replacement chars. */
function cleanPageText(raw: string): string {
  return raw
    .replace(/\uFEFF/g, "")
    .replace(/\u00AD/g, "")
    .replace(/\uFB00/g, "ff")
    .replace(/\uFB01/g, "fi")
    .replace(/\uFB02/g, "fl")
    .replace(/\uFB03/g, "ffi")
    .replace(/\uFB04/g, "ffl")
    .replace(/\uFB05/g, "st")
    .replace(/\uFB06/g, "st")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\u00A0/g, " ")
    .replace(/\uFFFD/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim()
}

function frequencyKey(line: string): string {
  return line.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim()
}

function isPageNumber(line: string): boolean {
  const value = line.trim()
  return (
    /^\[?\s*(?:page\s*)?\d{1,4}\s*\]?$/i.test(value) ||
    /^\[?rev\.?\s*\d{4}\]?$/i.test(value) ||
    /^[A-Z]?\d+\s*[-–]\s*\d+\s*\[issue\s*\d+\]$/i.test(value) ||
    /^\d{1,4}\s*\|/.test(value) ||
    (/^[A-Z]{1,3}\d+\s*[-–]\s*\d+/.test(value) && value.length < 30)
  )
}

function isNoiseLine(line: string): boolean {
  const value = line.trim()
  if (!value) return false
  if (isPageNumber(value)) return true
  if (/^section$/i.test(value)) return true
  if (/^\]$/.test(value)) return true
  if (/^Ordinance,\s*\d{4}/i.test(value)) return true
  if (/^\[?.*\(Act No\.\s*\d+.*\)\s*on\s+\d{1,2}\s+\w+\s+\d{4}\]?$/i.test(value)) {
    return true
  }
  if (/^\[(act no\.|l\.n\.|legal notice|revised|amended)/i.test(value) && /\]$/.test(value)) {
    return true
  }
  if (/^\[?rev\.?\s*\d{4}\]?$/i.test(value)) return true
  return false
}

function findStartPage(pages: string[]): number {
  for (let index = 0; index < pages.length; index++) {
    if (/PREAMBLE/i.test(pages[index]) && /We,\s*the\s*people/i.test(pages[index])) {
      return index
    }
  }
  for (let index = 0; index < pages.length; index++) {
    if (/An Act of Parliament/i.test(pages[index])) {
      return index
    }
  }
  for (let index = 0; index < pages.length; index++) {
    if (/CHAPTER ONE/i.test(pages[index]) && /SOVEREIGNTY/i.test(pages[index])) {
      return index
    }
  }
  return 0
}

/**
 * Recovers clean provision titles from the arrangement-of-sections pages that
 * precede the start of the Act/Constitution. This is more reliable than
 * guessing which preceding line is a title.
 */
function parseTocTitles(pages: string[]): Map<string, string> {
  const titles = new Map<string, string>()

  for (const page of pages) {
    for (const rawLine of page.split("\n")) {
      const line = rawLine.trim()
      if (!line || line.length > 180) continue

      const match = line.match(
        /^(\d{1,3}[A-Z]?)\s*[-.)—–]\s*(.+?)(?:\s+\.{3,}\s*\d{1,4}|\s+\d{1,4})?\.?$/,
      )
      if (!match) continue

      const number = match[1].toUpperCase()
      const title = match[2]
        .replace(/\s+\.{3,}\s*\d{1,4}$/, "")
        .replace(/\s+\d{1,4}$/, "")
        .replace(/\.$/, "")
        .trim()

      if (title.length < 4 || title.length > 150) continue
      if (!/^[A-Z]/.test(title)) continue
      if (/^\(/.test(title)) continue
      if (/[;,]$/.test(title)) continue
      if (/\bAct No\./i.test(title)) continue
      if (/\b(shall|may|must|means|includes)\b/i.test(title)) continue
      if (!titles.has(number)) titles.set(number, title)
    }
  }

  return titles
}

/** Lines that repeat in the top/bottom margin of most pages (headers/footers). */
function findRepeatedLines(pages: string[]): Set<string> {
  const counts = new Map<string, number>()

  for (const page of pages) {
    const lines = page.split("\n").map((line) => line.trim()).filter(Boolean)
    const candidates = [...lines.slice(0, 5), ...lines.slice(-3)]
    const seen = new Set<string>()

    for (const line of candidates) {
      if (line.length > 120) continue
      const key = frequencyKey(line)
      if (!key || seen.has(key)) continue
      seen.add(key)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }

  const threshold = Math.max(3, Math.ceil(pages.length * 0.25))
  return new Set(
    [...counts.entries()].filter(([, count]) => count >= threshold).map(([key]) => key),
  )
}

/** Joins words split by a line-end hyphen, without destroying real compounds. */
function joinHyphenatedLines(lines: string[]): string[] {
  const out: string[] = []

  for (const line of lines) {
    if (out.length > 0 && line.trim()) {
      const previous = out[out.length - 1]
      if (/[A-Za-z]-$/.test(previous) && /^[a-z]/.test(line.trim())) {
        const prefix = previous.slice(0, -1).split(/\s+/).pop()?.toLowerCase() ?? ""
        if (!COMPOUND_PREFIXES.has(prefix)) {
          out[out.length - 1] = previous.slice(0, -1) + line.trim()
          continue
        }
      }
    }
    out.push(line)
  }

  return out
}

function cleanTitle(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/^[\s—–:.-]+/, "")
    .replace(/[\s—–:.-]+$/, "")
    .replace(/\.$/, "")
    .trim()
    .slice(0, 160)
}

function cleanReference(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/\s*—\s*/g, " — ")
    .replace(/\s*–\s*/g, " — ")
    .trim()
    .slice(0, 180)
}

function isTitleLine(line: string): boolean {
  const value = line.trim()
  if (value.length < 3 || value.length > 120) return false
  if (!/^[A-Z]/.test(value)) return false
  if (!/\.$/.test(value)) return false
  if (value.split(/\s+/).length > 14) return false
  if (/\b(shall|may|must|means|includes)\b/i.test(value)) return false
  if (/^\(/.test(value)) return false
  return true
}

function isSectionHeading(rest: string): boolean {
  const value = rest.trim()
  if (value.length < 2 || value.length > 160) return false
  if (!/^[A-Z]/.test(value)) return false
  if (/^\(/.test(value)) return false
  if (/[,;:]$/.test(value)) return false
  if (/—$/.test(value)) return false
  if (/\(Act No\.|Ordinance,\s*\d{4}/i.test(value)) return false
  if (value.split(/\s+/).length > 24) return false
  return true
}

function nextNonEmptyLine(lines: string[], index: number): string | null {
  for (let cursor = index + 1; cursor < lines.length; cursor++) {
    const value = lines[cursor].trim()
    if (value) return value
  }
  return null
}

function lastNonEmptyIndex(lines: string[]): number {
  for (let index = lines.length - 1; index >= 0; index--) {
    if (lines[index].trim()) return index
  }
  return -1
}

function titleCaseOrdinal(value: string): string {
  const upper = value.toUpperCase().trim()
  if (/^[IVXLC]+$/.test(upper)) return upper
  return upper
    .split(/\s+/)
    .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
    .join(" ")
}

function numberBase(token: string): number {
  return Number(token.replace(/[A-Z].*$/, ""))
}

/** Allows 76 -> 76A but rejects out-of-order cross-references and repeats. */
function shouldStartNumbered(token: string, lastToken: string | null): boolean {
  if (!lastToken) return true
  const base = numberBase(token)
  const lastBase = numberBase(lastToken)
  if (base > lastBase) return true
  if (base === lastBase && token !== lastToken) return true
  return false
}

function isAllCapsContinuation(value: string): boolean {
  const line = value.trim()
  if (!line || line.length > 90) return false
  if (!/^[A-Z0-9]/.test(line)) return false
  if (!/^[A-Z0-9\s,&.'’()\-–—:]+$/.test(line)) return false
  return /[A-Z]{2,}/.test(line)
}

/** Joins up to two all-caps continuation lines onto a Part/Chapter/Schedule title. */
function readWrappedHeading(
  lines: string[],
  index: number,
  firstTitle: string,
): { title: string; consumed: number } {
  let title = firstTitle.trim()
  let consumed = 0
  let cursor = index + 1

  while (cursor < lines.length && consumed < 2) {
    const line = lines[cursor].trim()
    if (!line) {
      cursor++
      continue
    }
    if (!isAllCapsContinuation(line)) break
    const combined = `${title} ${line}`.replace(/\s+/g, " ").trim()
    if (combined.length > 170) break
    title = combined
    consumed = cursor - index
    cursor++
  }

  return { title: cleanTitle(title), consumed }
}

function parseProvisions(
  lines: string[],
  sourceType: SourceType,
  tocTitles: Map<string, string>,
): Provision[] {
  const provisions: Provision[] = []
  const state: {
    current: Provision | null
    inSchedule: boolean
    lastArticle: string | null
    lastSection: string | null
  } = {
    current: null,
    inSchedule: false,
    lastArticle: null,
    lastSection: null,
  }
  const currentRef = () => state.current

  const pushCurrent = () => {
    const current = state.current
    if (!current) return
    while (current.body.length > 0 && !current.body[current.body.length - 1].trim()) {
      current.body.pop()
    }
    provisions.push(current)
    state.current = null
  }

  const startProvision = (reference: string, body: string[] = []) => {
    pushCurrent()
    state.current = { reference: cleanReference(reference), body }
  }

  const appendLine = (line: string) => {
    const current = state.current ?? { reference: "Preamble", body: [] }
    if (!state.current) state.current = current
    current.body.push(line)
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    if (!line) {
      const current = currentRef()
      if (current) current.body.push("")
      continue
    }
    if (isNoiseLine(line)) continue

    // ── Part / Chapter / Schedule headings ─────────────────────────────
    const part = line.match(/^PART\s+([IVXLC\d]+)\s*[-—–]\s*(.+)$/i)
    if (part) {
      if (state.inSchedule) {
        appendLine(line)
        continue
      }
      const wrapped = readWrappedHeading(lines, index, cleanTitle(part[2]))
      startProvision(`Part ${part[1].toUpperCase()} — ${wrapped.title}`)
      index += wrapped.consumed
      continue
    }

    const chapter = line.match(/^CHAPTER\s+([A-Z]+|\d+)\s*[-—–]\s*(.+)$/i)
    if (chapter) {
      if (state.inSchedule) {
        appendLine(line)
        continue
      }
      const wrapped = readWrappedHeading(lines, index, cleanTitle(chapter[2]))
      startProvision(`Chapter ${titleCaseOrdinal(chapter[1])} — ${wrapped.title}`)
      index += wrapped.consumed
      continue
    }

    const schedule = line.match(
      new RegExp(
        `^((?:${ORDINALS})\\s+SCHEDULE|SCHEDULE)\\b\\s*(?:[-—–]\\s*(.*))?$`,
        "i",
      ),
    )
    if (schedule) {
      const label = titleCaseOrdinal(schedule[1])
      const firstTitle = cleanTitle(schedule[2] ?? "").replace(/^\[.*?\]\s*/, "")
      const hasOrdinal = schedule[1].toUpperCase() !== "SCHEDULE"
      // Bare "SCHEDULE" lines are usually running headers or cross-references.
      // All four source PDFs use ordinal schedules (First, Second, ...).
      if (!hasOrdinal) {
        appendLine(line)
        continue
      }
      const wrapped = readWrappedHeading(lines, index, firstTitle)
      state.inSchedule = true
      startProvision(wrapped.title ? `${label} — ${wrapped.title}` : label)
      index += wrapped.consumed
      continue
    }

    if (!state.inSchedule) {
      // Repealed/deleted sections are not current law; skip the standalone
      // "[Repealed ...]" line instead of appending it to the previous section.
      if (/^\d{1,3}[A-Z]?\.\s*\[(Repealed|Deleted|Spent)\b/i.test(line)) continue

      // ── Explicit "ARTICLE 49" / "SECTION 29" labels ─────────────────
      const explicit = line.match(/^(ARTICLE|SECTION)\s+(\d+[A-Z]?)\s*[-—–:]?\s*(.*)$/i)
      if (explicit) {
        const kind = explicit[1].toUpperCase() === "ARTICLE" ? "Article" : "Section"
        const number = explicit[2].toUpperCase()
        const rest = explicit[3].trim()
        const next = nextNonEmptyLine(lines, index)
        const headingLike =
          rest === ""
            ? Boolean(next?.startsWith("("))
            : isSectionHeading(rest)

        if (
          headingLike &&
          kind === "Article" &&
          sourceType === "constitution" &&
          shouldStartNumbered(number, state.lastArticle)
        ) {
          state.lastArticle = number
          const title = tocTitles.get(number) ?? cleanTitle(rest)
          startProvision(title ? `${kind} ${number} — ${title}` : `${kind} ${number}`)
          continue
        }

        if (
          headingLike &&
          kind === "Section" &&
          sourceType !== "constitution" &&
          shouldStartNumbered(number, state.lastSection)
        ) {
          state.lastSection = number
          const title = tocTitles.get(number) ?? cleanTitle(rest)
          startProvision(title ? `${kind} ${number} — ${title}` : `${kind} ${number}`)
          continue
        }
      }

      // ── Constitution: "Rights of arrested persons." + "49. (1) ..." ─
      if (sourceType === "constitution") {
        const article = line.match(/^(\d{1,3}[A-Z]?)\.\s*(.*)$/)
        if (article) {
          const number = article[1].toUpperCase()
          if (!shouldStartNumbered(number, state.lastArticle)) {
            appendLine(line)
            continue
          }
          const rest = article[2].trim()

          // The title usually sits on the line immediately before the number.
          // Always remove it from the previous provision so the previous chunk
          // does not absorb the next article's heading.
          let lookbackTitle = ""
          const current = currentRef()
          if (current && current.body.length > 0) {
            const titleIndex = lastNonEmptyIndex(current.body)
            if (titleIndex >= 0 && isTitleLine(current.body[titleIndex])) {
              lookbackTitle = cleanTitle(current.body[titleIndex])
              current.body.splice(titleIndex, 1)
              while (
                current.body.length > 0 &&
                !current.body[current.body.length - 1].trim()
              ) {
                current.body.pop()
              }
            }
          }

          const title = tocTitles.get(number) || lookbackTitle
          state.lastArticle = number
          startProvision(
            title ? `Article ${number} — ${title}` : `Article ${number}`,
            rest ? [rest] : [],
          )
          continue
        }
      } else {
        // ── Acts: "29. Arrest without warrant" ──────────────────────────
        const section = line.match(/^(\d{1,3}[A-Z]?)\.\s+(.+)$/)
        if (section) {
          const number = section[1].toUpperCase()
          const rest = section[2].trim()
          if (
            isSectionHeading(rest) &&
            shouldStartNumbered(number, state.lastSection)
          ) {
            state.lastSection = number
            const title = tocTitles.get(number) ?? cleanTitle(rest)
            startProvision(title ? `Section ${number} — ${title}` : `Section ${number}`)
            continue
          }
        }
      }
    }

    appendLine(line)
  }

  pushCurrent()
  return provisions
}

/** Merges repeated headings (running headers, repeated schedule titles). */
function dedupeProvisions(provisions: Provision[]): {
  provisions: Provision[]
  merged: string[]
} {
  const byReference = new Map<string, Provision>()
  const merged: string[] = []

  for (const provision of provisions) {
    const existing = byReference.get(provision.reference)
    if (!existing) {
      byReference.set(provision.reference, {
        reference: provision.reference,
        body: [...provision.body],
      })
      continue
    }

    const existingBody = existing.body.join("\n").trim()
    const newBody = provision.body.join("\n").trim()
    if (!newBody) continue
    if (!existingBody) {
      existing.body = [...provision.body]
      continue
    }
    if (existingBody === newBody || existingBody.includes(newBody)) continue
    if (newBody.includes(existingBody)) {
      existing.body = [...provision.body]
      merged.push(provision.reference)
      continue
    }

    existing.body = [...existing.body, "", ...provision.body]
    merged.push(provision.reference)
  }

  return { provisions: [...byReference.values()], merged: [...new Set(merged)] }
}

function buildMarkdown(meta: Meta, provisions: Provision[]): string {
  const frontMatter = [
    "<!--",
    `title: ${meta.title}`,
    `source_type: ${meta.sourceType}`,
    `official_url: ${meta.officialUrl ?? ""}`,
    `last_verified: ${meta.lastVerified ?? ""}`,
    `corpus_version: ${meta.corpusVersion}`,
    `tags: ${meta.tags.join(", ")}`,
    `generated_from: ${meta.file}`,
    `generated_at: ${new Date().toISOString()}`,
    "review_status: draft",
    "-->",
  ].join("\n")

  const body = provisions
    .map((provision) => `#### ${provision.reference}\n\n${provision.body.join("\n").trim()}`)
    .join("\n\n")

  return `${frontMatter}\n\n${body}\n`
}

function buildReport(
  meta: Meta,
  pages: number,
  startPage: number,
  provisions: Provision[],
  tocTitles: Map<string, string>,
  mergedDuplicates: string[],
  output: string,
): Report {
  const duplicates = new Map<string, number>()
  for (const provision of provisions) {
    duplicates.set(provision.reference, (duplicates.get(provision.reference) ?? 0) + 1)
  }

  const byLength = [...provisions].sort(
    (a, b) => b.body.join("\n").length - a.body.join("\n").length,
  )
  const longest = byLength[0]
    ? { reference: byLength[0].reference, chars: byLength[0].body.join("\n").length }
    : null
  const shortest = byLength.at(-1)
    ? { reference: byLength.at(-1)!.reference, chars: byLength.at(-1)!.body.join("\n").length }
    : null

  const suspicious: string[] = []
  for (const provision of provisions) {
    const body = provision.body.join("\n").trim()
    if (body.length === 0) continue
    if (body.length < 80) {
      suspicious.push(`short body (${body.length} chars): ${provision.reference}`)
    }
    if (/\uFFFD|[?]{3,}/.test(body)) {
      suspicious.push(`garbled characters: ${provision.reference}`)
    }
    const nonAscii = body.match(/[^\x00-\x7F]/g)?.length ?? 0
    if (nonAscii > 0 && nonAscii / Math.max(body.length, 1) > 0.02) {
      suspicious.push(`high non-ASCII ratio: ${provision.reference}`)
    }
    const longLine = body.split("\n").find((line) => line.length > 600)
    if (longLine) suspicious.push(`very long line: ${provision.reference}`)
  }

  const sectionNumbers = provisions
    .map((provision) => provision.reference.match(/^(Article|Section)\s+(\d+)/i)?.[2])
    .filter((value): value is string => Boolean(value))
    .map(Number)
    .filter((value) => Number.isFinite(value))

  const uniqueNumbers = [...new Set(sectionNumbers)].sort((a, b) => a - b)
  const possibleGaps: string[] = []
  for (let cursor = 1; cursor < uniqueNumbers.length; cursor++) {
    const previous = uniqueNumbers[cursor - 1]
    const next = uniqueNumbers[cursor]
    if (next - previous > 1) {
      possibleGaps.push(
        `${previous + 1}${next - previous > 2 ? `–${next - 1}` : ""}`,
      )
    }
  }

  const matchedNumbers = new Set(
    provisions
      .map((provision) => provision.reference.match(/^(Article|Section)\s+(\d+[A-Z]?)/i)?.[2])
      .filter((value): value is string => Boolean(value))
      .map((value) => value.toUpperCase()),
  )
  const unmatchedToc = [...tocTitles.keys()].filter((number) => !matchedNumbers.has(number))

  return {
    file: meta.file,
    output,
    pages,
    startPage: startPage + 1,
    provisionCount: provisions.length,
    tocTitles: tocTitles.size,
    emptyBodies: provisions.filter((provision) => !provision.body.join("\n").trim()).length,
    duplicates: [...duplicates.entries()]
      .filter(([, count]) => count > 1)
      .map(([reference, count]) => `${reference} (${count}×)`),
    mergedDuplicates,
    possibleGaps: possibleGaps.slice(0, 20),
    longest,
    shortest,
    suspicious: suspicious.slice(0, 20),
    firstReferences: provisions.slice(0, 8).map((provision) => provision.reference),
    unmatchedToc: unmatchedToc.slice(0, 20),
  }
}

async function convertFile(file: string, manifest: Manifest): Promise<Report> {
  const entry = manifest[file] ?? {}
  const title = entry.title?.trim() || inferTitle(file)
  const sourceType = entry.source_type ?? inferSourceType(title)
  const meta: Meta = {
    title,
    sourceType,
    officialUrl: entry.official_url?.trim() || null,
    lastVerified: entry.last_verified?.trim() || null,
    corpusVersion: today,
    tags: mergeTags(entry.tags ?? inferTags(title)),
    file,
  }

  console.log(`\n📄 ${file}`)
  console.log(`   title: ${meta.title} (${meta.sourceType})`)

  const buffer = new Uint8Array(readFileSync(path.join(inputDir, file)))
  const pdf = await getDocumentProxy(buffer)
  const extracted = await extractText(pdf, { mergePages: false })
  const pages = (Array.isArray(extracted.text) ? extracted.text : [extracted.text]) as string[]
  const cleanedPages = pages.map(cleanPageText)

  const startPage = findStartPage(cleanedPages)
  if (startPage === 0) {
    console.warn("   ⚠ could not confidently find the start page; using page 1")
  }

  const repeated = findRepeatedLines(cleanedPages)
  const tocTitles = parseTocTitles(cleanedPages.slice(0, startPage))

  const lines: string[] = []
  for (let index = startPage; index < cleanedPages.length; index++) {
    for (const rawLine of cleanedPages[index].split("\n")) {
      const line = rawLine.trim()
      if (!line) {
        lines.push("")
        continue
      }
      if (isNoiseLine(line)) continue
      if (repeated.has(frequencyKey(line))) continue
      lines.push(line)
    }
    lines.push("")
  }

  const parsedProvisions = parseProvisions(joinHyphenatedLines(lines), sourceType, tocTitles)
  const { provisions, merged } = dedupeProvisions(parsedProvisions)
  const slug = slugify(meta.title)
  const outputPath = path.join(outDir, `${slug}.md`)
  const report = buildReport(
    meta,
    pages.length,
    startPage,
    provisions,
    tocTitles,
    merged,
    path.relative(process.cwd(), outputPath),
  )

  console.log(
    `   pages: ${pages.length}, start page: ${startPage + 1}, provisions: ${provisions.length}, TOC titles: ${tocTitles.size}`,
  )
  if (report.longest) {
    console.log(`   longest: ${report.longest.reference} (${report.longest.chars} chars)`)
  }
  if (report.shortest) {
    console.log(`   shortest: ${report.shortest.reference} (${report.shortest.chars} chars)`)
  }
  if (report.emptyBodies > 0) console.warn(`   ⚠ ${report.emptyBodies} empty provisions`)
  if (report.duplicates.length > 0) {
    console.warn(`   ⚠ duplicate references: ${report.duplicates.slice(0, 5).join("; ")}`)
  }
  if (report.mergedDuplicates.length > 0) {
    console.warn(`   ⚠ merged duplicate headings: ${report.mergedDuplicates.slice(0, 5).join("; ")}`)
  }
  if (report.possibleGaps.length > 0) {
    console.warn(`   ⚠ possible numbering gaps: ${report.possibleGaps.join(", ")}`)
  }
  if (report.unmatchedToc.length > 0) {
    console.warn(`   ⚠ TOC entries not found in body: ${report.unmatchedToc.join(", ")}`)
  }
  for (const warning of report.suspicious.slice(0, 8)) {
    console.warn(`   ⚠ ${warning}`)
  }
  console.log(`   first: ${report.firstReferences.join(" | ")}`)

  if (dryRun) {
    console.log("   dry run — not written")
    return report
  }

  mkdirSync(outDir, { recursive: true })
  if (existsSync(outputPath) && !force) {
    console.warn(`   ⚠ ${report.output} already exists — use --force to overwrite`)
    return report
  }
  writeFileSync(outputPath, buildMarkdown(meta, provisions))
  console.log(`   ✅ draft written: ${report.output}`)
  console.log("   DRAFT ONLY — review headings/OCR, fill last_verified, then move to corpus/ and run pnpm ingest")
  return report
}

async function main() {
  if (!existsSync(inputDir)) {
    throw new Error(`Missing ${path.relative(process.cwd(), inputDir)}/ — create it and add PDFs`)
  }

  const manifest: Manifest =
    existsSync(manifestPath)
      ? (JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest)
      : {}

  const files = (fileArg ? [fileArg] : readdirSync(inputDir).filter((file) => /\.pdf$/i.test(file)))
    .filter((file) => /\.pdf$/i.test(file))
    .sort()

  if (files.length === 0) throw new Error(`No PDFs found in ${path.relative(process.cwd(), inputDir)}/`)

  const reports: Report[] = []
  for (const file of files) {
    if (!existsSync(path.join(inputDir, file))) {
      console.warn(`⚠ skipping missing file: ${file}`)
      continue
    }
    reports.push(await convertFile(file, manifest))
  }

  if (!dryRun) {
    mkdirSync(outDir, { recursive: true })
    writeFileSync(
      path.join(outDir, "_report.json"),
      JSON.stringify({ generatedAt: new Date().toISOString(), reports }, null, 2),
    )
    console.log(`\nReport: ${path.relative(process.cwd(), path.join(outDir, "_report.json"))}`)
  }

  const total = reports.reduce((sum, report) => sum + report.provisionCount, 0)
  console.log(
    `\nDone. ${reports.length} PDFs, ${total} draft provisions. Nothing was ingested — review before moving drafts into corpus/.`,
  )
}

main().catch((error) => {
  console.error("❌ PDF conversion failed:", error instanceof Error ? error.message : error)
  process.exit(1)
})
