# Sheria Bot

A web app that lets a Kenyan ask plain-language legal questions ("can the officer search my car without a warrant?") and get a grounded answer sourced directly from Kenyan law — the Constitution, the Traffic Act, the Criminal Procedure Code, the National Police Service Act, and related statutes. Grounded via pgvector retrieval, generated via OpenRouter, always citing its sources. This is legal information, not legal advice.

See `Blueprint.md` (spec / build order) and `Design.md` (visual system: warm cream/terracotta editorial aesthetic).

## Stack

- Next.js 16.4.2 App Router + TypeScript, pnpm
- Tailwind v4 + shadcn (radix-maia style, remixicon icons)
- Neon Postgres + pgvector (law chunks `vector(1024)`)
- Zod for request + LLM output validation
- sonner for toasts

## Setup

1. Copy `.env.example` → `.env` and fill in: Neon pooled `DATABASE_URL`, `GROQ_API_KEY` (generation + classification; key starts with `gsk_`), `GEMINI_API_KEY` (embeddings — free tier), `SESSION_SECRET`, and `ADMIN_SEED_EMAIL`/`ADMIN_SEED_PASSWORD`.
2. `pnpm install`
3. `pnpm db:migrate` — creates all tables + pgvector extension (idempotent).
4. `pnpm db:seed` — upserts the admin account from env vars (signup is a plain email + password flow; no invite gate).
5. `pnpm ingest` — ingests `corpus/*.md` into law_sources/law_chunks (requires GEMINI_API_KEY). `pnpm ingest --check` spot-checks 10 random chunks with citations.
6. `pnpm dev` → http://localhost:3000

## Current feature status

| Feature | Status |
|---|---|
| Project scaffold (Next.js 16, Tailwind, shadcn, pnpm) | ✅ done |
| Env template + models: Groq (chat/classify) + Gemini (embeddings) | ✅ done |
| DB schema + migration (pgvector 768-dim) | ✅ done |
| Seed: admin account (`pnpm db:seed`) | ✅ done |
| Auth (plain email+password signup, login, logout, DB sessions, `proxy.ts` gate) | ✅ done — tested |
| Groq + Gemini clients, law chunker, ingestion CLI | ✅ done — 24 chunks ingested |
| Seed corpus (Constitution Bill of Rights subset, NPS Act, Traffic Act, IPOA Act) | ✅ done — needs periodic re-verification vs kenyalaw.org |
| `/api/ask` retrieval → grounding → generation pipeline | ✅ done — tested (grounded, refusal, 401, 403 paths) |
| Chat UI (login, quick scenarios, streamed structured answer, citations) | ✅ done |
| Admin upload flow + usage dashboard | ✅ done — tested (upload, list, delete) |
| Rate limiting (per-user + IP) | ✅ done (in-memory; logic simple enough to trust) |

## Auth

Plain email + password signup (`/signup`) and login (`/login`), logout. DB sessions: 32-byte token in an httpOnly cookie (`sheria_session`), only its SHA-256 hash stored in `sessions`. `proxy.ts` does optimistic redirects; route handlers/server pages re-verify. Admin role via `users.role` — the admin account is seeded from `ADMIN_SEED_EMAIL`/`ADMIN_SEED_PASSWORD` env vars, which live only in gitignored `.env`. There is no invite-code gate (the table was dropped from the schema).

## AI models (Groq + Gemini — change via env vars, never hard-coded)

| Role | Model | Env var |
|---|---|---|
| Answer generation (primary) | `openai/gpt-oss-120b` (strict structured outputs) | `CHAT_MODEL_PRIMARY` |
| Answer generation (fallback) | `openai/gpt-oss-20b` | `CHAT_MODEL_FALLBACKS` |
| Classification ( keyword-first) | `openai/gpt-oss-20b` | `CLASSIFIER_MODEL` |
| Embeddings (free tier) | `gemini-embedding-001`, 768-dim output, Google AI Studio key | `EMBEDDING_MODEL`, `EMBEDDING_DIM`, `GEMINI_API_KEY` |

- `llama-3.1-8b-instant` and `llama-3.3-70b-versatile` were withdrawn from Groq's catalog during initial testing (Oct 2026) — an object lesson for the fallback-chain rule; the chain now relies on gpt-oss family only.
- gpt-oss models are reasoning-style: budget generous `max_completion_tokens` (hidden reasoning precedes the JSON content).
- Groq **strict** `json_schema` mode requires every property in `required` — `confidence_note` is a required-but-free-form field in the schema for this reason.
- Grounding floor `MIN_SIMILARITY=0.58` was calibrated on this corpus (in-corpus legal Qs peak ≥ 0.60 top-1; off-corpus ≤ ~0.56). Recalibrate if the embedding model or corpus changes materially.
- Embedding swaps require re-ingesting the whole corpus and bumping `EMBEDDING_DIM` + the `vector(768)` column (Blueprint 4.2/6.2 rule).

## Law corpus coverage (Blueprint §14 — grown deliberately, verified by hand)

- Constitution of Kenya 2010 — Bill of Rights subset: Art. 24, 28, 29, 31, 37, 39, 49, 50, 51
- National Police Service Act 2011 — s. 57–61, 87, Fifth Schedule (arrest rules), Sixth Schedule (use-of-force rules)
- Traffic Act (Cap. 403) — s. 36, 73, 103A, 103B
- IPOA Act 2011 — s. 6, 25 + complaints channels

Kenya Law forbids automated scraping, so the corpus is hand-built (`corpus/*.md` with front-matter metadata). Each file carries `last_verified`; re-verify against kenyalaw.org before relying on any provision in a real situation, and re-ingest with `pnpm ingest` after edits.

## Changelog

- **2026-10-23** — Dev-leftover cleanup: removed `scripts/chunk-check.ts` + stray output file, dropped the unused `invite_codes` table from the schema and the live DB, and tightened the `source_type` CHECK constraint (removed the leftover `'test'` value). Blueprint §6.2/README updated; app re-verified.
- **2026-10-23** — End-to-end verified: grounded ask with citations, no-grounding refusal (threshold calibrated to 0.58), 401/403 guards, admin upload/sources/delete, dashboard. Removed invite-code requirement per owner decision (normal signup; Blueprint §5 updated to match). Model chain updated after Groq withdrew the llama models — classifier/fallback now `openai/gpt-oss-20b`; blueprint security notes updated. Migration/seed/ingest all pass; lint, typecheck and build clean (15 routes).
- **2026-10-23** — Built `/api/ask` full 10-step pipeline + streaming NDJSON renderer, chat UI, admin dashboard/upload, rate limiter; ingested 24-chunk seed corpus (Gemini embeddings); README/Blueprint converted from OpenRouter to Groq per owner decision.
- **2026-10-23** — Schema + pgvector migration live on Neon; admin seeded; auth (signup/login/logout/me + DB sessions + `proxy.ts`) built; Groq/Gemini model layer, law chunker, ingestion CLI built.
- **2026-10-23** — Provider decision: Groq replaces OpenRouter for chat/classification (Groq has no embeddings API); Gemini embeddings (free tier, 768-dim) chosen for vector search.
- **2026-10-23** — Added `.env.example`; README rewritten from template boilerplate.
- **2026-10-23** — Scaffolded from Next.js 16 + shadcn (radix-maia) template.
