import { getSql } from "@/lib/db"

export const dynamic = "force-dynamic"

/**
 * Usage dashboard (Blueprint Section 13) — aggregates question_logs only:
 * patterns, never question text (deliberately not stored).
 */

export default async function AdminDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>
}) {
  const { range } = await searchParams
  const days = range === "7" ? 7 : range === "30" ? 30 : 0
  const sql = getSql()

  const totals =
    days > 0
      ? await sql`SELECT count(*)::int AS total FROM question_logs WHERE created_at > now() - ${`${days} days`}::interval`
      : await sql`SELECT count(*)::int AS total FROM question_logs`

  const byCategory = (days > 0
    ? await sql`
        SELECT category, count(*)::int AS count FROM question_logs
        WHERE created_at > now() - ${`${days} days`}::interval
        GROUP BY category ORDER BY count DESC
      `
    : await sql`
        SELECT category, count(*)::int AS count FROM question_logs
        GROUP BY category ORDER BY count DESC
      `) as Array<{ category: string; count: number }>

  const perDay = (
    await sql`
      SELECT date_trunc('day', created_at)::date AS day, count(*)::int AS count
      FROM question_logs
      WHERE created_at > now() - interval '14 days'
      GROUP BY day ORDER BY day
    `
  ) as Array<{ day: string; count: number }>

  const generationByModel = (days > 0
    ? await sql`
        SELECT provider, model, count(*)::int AS requests,
               coalesce(sum(total_tokens), 0)::int AS tokens
        FROM generation_logs
        WHERE created_at > now() - ${`${days} days`}::interval
        GROUP BY provider, model ORDER BY requests DESC
      `
    : await sql`
        SELECT provider, model, count(*)::int AS requests,
               coalesce(sum(total_tokens), 0)::int AS tokens
        FROM generation_logs
        GROUP BY provider, model ORDER BY requests DESC
      `) as Array<{ provider: string; model: string; requests: number; tokens: number }>

  const generationTotals = (
    days > 0
      ? await sql`
          SELECT count(*)::int AS requests,
                 coalesce(sum(total_tokens), 0)::int AS tokens,
                 coalesce(sum(total_tokens) FILTER (WHERE status = 'failed'), 0)::int AS failed_tokens
          FROM generation_logs
          WHERE created_at > now() - ${`${days} days`}::interval
        `
      : await sql`
          SELECT count(*)::int AS requests,
                 coalesce(sum(total_tokens), 0)::int AS tokens,
                 coalesce(sum(total_tokens) FILTER (WHERE status = 'failed'), 0)::int AS failed_tokens
          FROM generation_logs
        `
  ) as Array<{ requests: number; tokens: number; failed_tokens: number }>

  const unclear = byCategory.find((row) => row.category === "unclear")?.count ?? 0
  const total = Number(totals[0]?.total ?? 0)
  const maxDay = Math.max(1, ...perDay.map((row) => row.count))
  const generated = generationTotals[0] ?? { requests: 0, tokens: 0, failed_tokens: 0 }

  return (
    <div className="grid gap-8">
      <div>
        <p className="eyebrow">Usage</p>
        <h1 className="mt-1 font-heading text-4xl font-normal">Questions asked</h1>
        <div className="mt-3 flex items-baseline gap-4">
          <span className="font-heading text-6xl font-normal text-foreground">{total}</span>
          <span className="text-sm text-muted-foreground">
            {days === 0 ? "all time" : `last ${days} days`}
          </span>
        </div>
        <div className="mt-3 flex gap-2 text-sm">
          {[
            { label: "All time", value: "all" },
            { label: "7 days", value: "7" },
            { label: "30 days", value: "30" },
          ].map((option) => {
            const search = option.value === "all" ? "" : `?range=${option.value}`
            const active = (range ?? "all") === option.value
            return (
              <a
                key={option.value}
                href={`/admin/dashboard${search}`}
                className={
                  active
                    ? "rounded-full bg-primary px-3.5 py-1.5 text-primary-foreground"
                    : "rounded-full border border-border px-3.5 py-1.5 text-muted-foreground hover:text-foreground"
                }
              >
                {option.label}
              </a>
            )
          })}
        </div>
      </div>

      <section>
        <p className="eyebrow">By category</p>
        {byCategory.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No questions logged yet.</p>
        ) : (
          <div className="mt-3 grid gap-2.5">
            {byCategory.map((row) => (
              <div key={row.category} className="flex items-center gap-3">
                <span className="w-32 text-sm text-muted-foreground">
                  {row.category.replaceAll("_", " ")}
                </span>
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full rounded-full bg-accent"
                    style={{ width: `${total ? Math.round((row.count / total) * 100) : 0}%` }}
                  />
                </div>
                <span className="w-10 text-right text-sm">{row.count}</span>
              </div>
            ))}
          </div>
        )}
        {unclear > 0 && (
          <p className="mt-3 text-sm text-muted-foreground">
            <span className="text-foreground">{unclear}</span> questions classified
            as unclear — if this stays high, expand the classifier keywords or the
            quick-scenario phrasing.
          </p>
        )}
      </section>

      <section>
        <p className="eyebrow">Models &amp; providers</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {generated.requests} generated answers · {generated.tokens.toLocaleString()} tokens
          {generated.failed_tokens > 0
            ? ` · ${generated.failed_tokens.toLocaleString()} tokens on failed attempts`
            : ""}
        </p>
        {generationByModel.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No generation activity yet.</p>
        ) : (
          <div className="mt-3 grid gap-2">
            {generationByModel.map((row) => (
              <div
                key={`${row.provider}:${row.model}`}
                className="flex items-center justify-between rounded-2xl border border-border bg-card px-4 py-2.5 text-sm"
              >
                <div>
                  <span className="text-foreground">{row.provider}</span>
                  <span className="ml-2 text-muted-foreground">{row.model}</span>
                </div>
                <span className="text-muted-foreground">
                  {row.requests} requests · {row.tokens.toLocaleString()} tokens
                </span>
              </div>
            ))}
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Provider/model and token counts only — no question or answer text is stored.
        </p>
      </section>

      <section>
        <p className="eyebrow">Last 14 days</p>
        {perDay.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No activity yet.</p>
        ) : (
          <div className="mt-3 flex h-28 items-end gap-1.5">
            {perDay.map((row) => (
              <div key={row.day} className="flex flex-1 flex-col items-center gap-1" title={`${row.day}: ${row.count}`}>
                <div
                  className="w-full rounded-t-lg bg-accent/80"
                  style={{ height: `${(row.count / maxDay) * 100}%`, minHeight: 3 }}
                />
                <span className="text-[10px] text-muted-foreground">
                  {new Date(row.day).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <p className="text-xs leading-relaxed text-muted-foreground">
        This dashboard shows patterns, not conversations — individual questions
        are deliberately not stored (Blueprint §6.2). Resist the urge to add a
        &ldquo;recent questions&rdquo; feed without reconsidering that privacy tradeoff.
      </p>
    </div>
  )
}
