import { redirect } from "next/navigation"
import Link from "next/link"
import { getCurrentUser } from "@/lib/auth"
import { Button } from "@/components/ui/button"

const SCENARIOS = ["Traffic stop", "Arrest", "Search of person or property", "Protest", "Detention"]

export default async function LandingPage() {
  const user = await getCurrentUser()
  if (user) redirect("/chat")

  return (
    <div className="relative min-h-screen overflow-hidden">
      {/* Signature blobs — terracotta + mustard, used with restraint (Design.md §2/§4) */}
      <div className="blob pointer-events-none absolute -top-32 -right-24 h-[26rem] w-[26rem] bg-accent/20" />
      <div className="blob-alt pointer-events-none absolute top-64 -left-40 h-80 w-80 bg-[#E3A23A]/25" />

      <main className="mx-auto flex min-h-screen max-w-6xl flex-col px-6 py-10 md:px-12">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="blob inline-block size-6 bg-accent" />
            <span className="font-heading text-2xl tracking-wide">Sheria</span>
          </div>
          <Button asChild className="rounded-full bg-primary text-primary-foreground">
            <Link href="/login">Sign in</Link>
          </Button>
        </header>

        <section className="grid flex-1 items-center gap-12 pt-20 pb-16 md:grid-cols-[7fr_5fr] md:pt-28">
          <div>
            <p className="eyebrow">Kenyan law, plain language</p>
            <h1 className="mt-4 text-5xl leading-[1.05] font-normal text-foreground md:text-7xl">
              Know your rights
              <br />
              <span className="text-accent">before you need them.</span>
            </h1>
            <p className="mt-8 max-w-xl text-lg leading-relaxed text-muted-foreground">
              Ask Sheria what the law actually says — at a traffic stop, during an
              arrest, in a search, at a protest or while in detention. Every answer
              is grounded in Kenyan law and cites the article and section it came
              from.
            </p>
            <div className="mt-10 flex items-center gap-4">
              <Button asChild size="lg" className="rounded-full bg-primary px-7 py-6 text-base">
                <Link href="/login">Ask your first question</Link>
              </Button>
              <Link
                href="/signup"
                className="text-sm text-muted-foreground underline-offset-4 hover:underline"
              >
                Create an account
              </Link>
            </div>
          </div>

          <div className="relative hidden md:block">
            <div className="blob mx-auto mt-8 aspect-square w-80 bg-card shadow-[0_16px_60px_rgb(27_26_23/8%)]" />
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="max-w-[12rem] text-center">
                <p className="font-heading text-4xl text-accent">24</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  hours later, you must be before a court or released
                </p>
                <p className="eyebrow mt-2">Constitution — Article 49(1)(g)(i)</p>
              </div>
            </div>
          </div>
        </section>

        <section className="pb-10">
          <p className="eyebrow">Common situations</p>
          <div className="mt-4 flex flex-wrap gap-3">
            {SCENARIOS.map((s) => (
              <span
                key={s}
                className="rounded-full border border-border bg-card px-4 py-2 text-sm text-muted-foreground"
              >
                {s}
              </span>
            ))}
          </div>
        </section>

        <footer className="mt-auto border-t border-border/70 pt-6 pb-2 text-sm leading-relaxed text-muted-foreground">
          <p>
            Sheria provides legal <span className="text-foreground">information</span>, not legal
            advice. For a real legal problem, consult a lawyer or contact legal aid.
          </p>
          <p className="mt-2 text-xs">
            Built with the Constitution of Kenya 2010 alongside cap. 403, cap. 75 and the
            police service statutes. Law verified as at the date on each source.
          </p>
        </footer>
      </main>
    </div>
  )
}
