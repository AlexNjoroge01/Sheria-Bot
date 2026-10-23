# Blueprint: Sheria Bot — Kenyan Law Rights Agent

> A lightweight-auth web app that lets a Kenyan ask plain-language legal
> questions ("can the officer search my car without a warrant?") and get a
> grounded answer sourced directly from Kenyan law — the Constitution, the
> Traffic Act, the Criminal Procedure Code, the National Police Service Act,
> and related statutes.

This document describes **what to build and in what order**, not how to
code it. Hand this file to the coding agent as the spec.

---

## 0. Agent Operating Rule — Read This First

**Every time the coding agent completes a unit of work (a feature, a schema
change, a new route, a config change, a fix) it must update `README.md` in
the same pass, before moving to the next task.** The README is the single
source of truth for "what currently exists and how to run it," and it must
never fall behind the actual code. At minimum, each update should keep these
sections current:
- Project name (**Sheria Bot**) and one-line description
- Setup steps (env vars needed, how to run migrations/ingestion, how to start the dev server)
- Current feature status (what's built, what's stubbed, what's not started)
- Auth: how to create an account (plain email + password), how login works
- Admin: how the admin account is seeded (reference the env var names only — the actual admin password from Section 13 must live in `.env.local`/secrets, never committed in plaintext to the repo, README included)
- Which Groq + Gemini models are configured for which role, and where to change them
- A dated changelog section at the bottom — one short line per update, newest on top

This is not optional polish — treat an undocumented change as an incomplete task.

---

## 1. Product Scope (v1)

**In scope:**
- Auth-gated access (Section 5): accounts are plain email + password signups (no invite gate), so the system stays closed while it's being tested and the shared Groq quota is protected from anonymous abuse.
- Single-page chat-style interface once logged in.
- User types a question in plain English or Swahili-English mix ("sheng" is common — retrieval and prompting must tolerate this).
- System retrieves relevant legal passages, generates a structured answer, and always shows which law/article/section it came from.
- Quick scenario buttons for common situations (traffic stop, arrest, search of person/property, protest rights, detention).
- Persistent disclaimer: this is legal information, not legal advice.

**Out of scope for v1:**
- OAuth, email verification, password reset flows — signup is plain email + password for a small test group (Section 5).
- Payments.
- User document upload (e.g. "review my contract"). This is a rights-information tool, not a document reviewer.
- Multi-turn memory beyond the current logged-in session.

---

## 2. High-Level Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                       Next.js App Router                           │
│                                                                      │
│  ┌───────────────┐        ┌──────────────────────────────────┐    │
│  │ Login/Signup   │  POST  │  /api/auth/*                       │    │
│  │ (gated by      │ ─────► │  session cookie issuance            │    │
│  │ + password)    │        └──────────────────────────────────┘    │
│  └───────┬────────┘                                                │
│          │ session cookie required for everything below            │
│  ┌───────▼────────┐        ┌──────────────────────────────────┐    │
│  │  Chat UI        │  POST  │  /api/ask  (auth-protected)         │    │
│  │  shadcn, sonner │ ─────► │  1. Verify session                  │    │
│  │                 │ ◄───── │  2. Validate request (Zod)          │    │
│  └────────────────┘  stream│  3. Classify question type          │    │
│                             │  4. Embed query                     │    │
│                             │  5. Vector search (pgvector)        │    │
│                             │  6. Build grounded prompt           │    │
│                             │  7. Call Groq (chat model)    │    │
│                             │  8. Validate LLM output (Zod)       │    │
│                             │  9. Stream structured response      │    │
│                             └──────────────┬───────────────────────┘    │
└────────────────────────────────────────────┼─────────────────────┘
                                              │
                      ┌────────────────────────┴────────────────────────┐
                      │                                                    │
             ┌────────▼─────────┐                             ┌─────────▼────────┐
             │  Postgres + pgvector │                             │   Groq API         │
             │  - users             │                             │   - chat model(s)   │
             │  - sessions           │                             │   - classifier      │
             │  - sessions           │                             └────────────────────┘
             │  - law_sources        │
             │  - law_chunks          │
             └───────────────────────┘
```

**One-time offline process** (done before launch, re-run when the law corpus
changes): a separate ingestion script reads source law documents, chunks
them, embeds each chunk, and writes them into Postgres. It does **not** run
on every user request.

---

## 3. Tech Stack Mapping

| Layer | Tool | Role |
|---|---|---|
| Framework | Next.js 16 App Router | Full-stack: UI + API routes in one deployable app |
| Language | TypeScript | End-to-end type safety |
| Validation | Zod | Validate (a) auth payloads, (b) incoming `/api/ask` requests, (c) LLM structured output before it reaches the client |
| Database | Postgres | Users, sessions, law source metadata, chunked text |
| Vector search | pgvector extension | Similarity search over embedded law chunks, no separate vector DB service needed |
| LLM access | Groq (chat + classification), Gemini API (embeddings) — see Section 4 for the exact free models |
| Toasts/errors | sonner | Login errors, retrieval failures, rate-limit notices, "answer may be incomplete" warnings |
| UI components | shadcn/ui | Login form, chat bubbles, skeletons (while streaming/retrieving), badges (source citations), tooltips (explain legal terms on hover) |

---

## 4. Model Selection (Groq for chat/classification, Gemini for embeddings)

Groq serves open-weight models on LPU inference via an OpenAI-compatible API.
Groq's catalog deprecates models over time, and Gemini's free-tier quotas can
change — treat the picks below as the **starting configuration**, not a
permanent decision, and build every model ID as an environment variable /
config value, never hard-coded inline, so swapping a model is a one-line
change. Answer generation passes a fallback chain (2–3 entries, not a single
model string) so a deprecated/down model falls through automatically.

### 4.1 Chat / generation + classification models (Groq)

Groq requests are pay-per-token (the gpt-oss models are the cheapest served);
the chat contract needs **structured outputs**, which Groq supports in strict
mode only on certain models — pick the primary accordingly.

| Role | Model | Why |
|---|---|---|
| Final answer generation (primary) | `openai/gpt-oss-120b` | Strongest non-enterprise model served by Groq at the time of writing; supports **strict** structured outputs (constrained decoding) — the mechanism the Zod-validated answer contract relies on. |
| Final answer generation (fallbacks) | `openai/gpt-oss-20b` | Same-family fallback, schema-compatible, cheaper. |
| Fast classification step (Section 7, step 3) | `openai/gpt-oss-20b` | Keyword matching runs first and usually settles it; the classifier fires only on inconclusive questions. |
| [Withdrawn Oct 2026] | `llama-3.1-8b-instant`, `llama-3.3-70b-versatile` | Disappeared from Groq's catalog during testing — with a valid key they now return `model_not_found`. Concrete proof for the env-var + fallback-chain rule. |

Notes:
- **Groq does not combine streaming/tool use with structured outputs** — the
  app generates non-streaming (structured), validates with Zod, then streams
  the validated sections to the client itself.
- Recheck Groq's deprecations page monthly; withdrawal notice is short.

### 4.2 Embedding model (Gemini API, free tier)

Groq does **not** serve embeddings (verified against their API reference —
chat, responses, audio, models, batches, files only). Use the Google Gemini
API free tier:

- **`gemini-embedding-001`** via `batchEmbedContents` (model ID in an env
  var so it can be swapped for `gemini-embedding-2` or successors without
  code changes) — free of charge, with generous free-tier throughput far
  above this app's needs (500k tokens/min at the time of writing).

**Hard constraints this model imposes on the rest of the system:**
1. **~2,048-token input limit per text.** Every chunk written by the
   ingestion pipeline (Section 6.3) must fit under this limit — in practice
   chunks are kept much smaller (~250 tokens) for retrieval quality.
2. **pgvector column dimension must match `EMBEDDING_DIM` (default 768)**
   via the model's `outputDimensionality` (Matryoshka-capable). If the
   embedding model is ever swapped, every existing embedding must be
   regenerated — embeddings from different models are not comparable or
   mixable in the same column.
3. **Document vs query task types:** chunks embed with
   `RETRIEVAL_DOCUMENT`; the live user question embeds with
   `RETRIEVAL_QUERY` — same model, matched task types, always.

**Privacy note:** Gemini's free tier may use submitted text to improve its
products. The embedded content is the *law itself* (public, non-sensitive) —
acceptable. The user's live question is also sent for embedding at query
time — the UI's disclaimer banner flags this, since a question could describe
a personal situation.

**Fallback embedding option:** a locally-run ONNX model such as
all-MiniLM-L6-v2 (384-dim) needs no API key at all; switching requires a full
re-ingestion plus a `vector(384)` column change.

## 5. Auth (new in this version)

Goal: keep the system open only to users who create accounts, with minimal
build effort — not a production-grade public auth system.

**Approach: plain credentials auth (signup = email + password; owner's decision — no invite gate).**
- `users` table: email, hashed password (never store plaintext — use a standard password hashing function), created_at.
- Signup form is a normal credentials signup: email + password. Zod validates both before the request touches the database.
- Login form: email + password → session cookie on success.
- `sessions` table (or a signed, httpOnly session cookie if you prefer to skip a sessions table for v1 — either is fine at this scale; a sessions table makes "log out this tester" trivial later, which is useful while actively testing).
- **Every route under `/api/ask` and the chat page itself must check for a valid session before doing anything else** — reject with 401 before spending any Groq/Gemini quota on an unauthenticated request.
- No email verification, no password reset flow, no OAuth providers — explicitly deferred past v1. If a tester is locked out, you reset their password manually via a database update or a small admin script.

This also solves the abuse-protection problem from the earlier no-auth
version more cleanly: rate limiting can now be **per-user**, not just
per-IP (Section 8).

---

## 6. Data Layer

### 6.1 Legal corpus — what goes in

Source documents (all public, from kenyalaw.org and the National Council for
Law Reporting):
1. Constitution of Kenya, 2010 — especially Chapter Four (Bill of Rights): Art. 29 (security of the person), Art. 31 (privacy), Art. 39 (freedom of movement), Art. 37 (assembly/protest), Art. 49 (rights of arrested persons), Art. 50 (fair hearing).
2. Criminal Procedure Code (Cap 75) — arrest powers, search and seizure.
3. National Police Service Act — officer conduct, use of force.
4. National Police Service Standing Orders — operational procedures for stops, searches, arrests.
5. Traffic Act (Cap 403) — what a traffic officer can and cannot demand at a stop.
6. IPOA Act — how and where to file a complaint against an officer.

Each source document gets an entry describing its title, type
(constitution/act/standing order), and official citation format, so every
answer can cite precisely (e.g. "Constitution of Kenya 2010, Article 49(1)(a)").

### 6.2 Database schema (conceptual, not DDL)

**`users`**
- id, email, password_hash, role (`user` | `admin`, default `user`), created_at

**`question_logs`** *(powers the usage dashboard, Section 13)*
- id, user_id (→ users.id), category (the value produced by the classify step, Section 7 step 3 — e.g. "traffic_stop", "arrest", "search", "protest", "detention", "general_rights", "unclear"), created_at
- Deliberately **does not** store the question text or the generated answer — the dashboard only needs counts and categories, and not retaining question content avoids keeping a log of potentially sensitive personal situations longer than necessary.

> No `invite_codes` — an early version of this design included an invite gate,
> then it was dropped (owner decision: plain signup). See Section 5.

**`sessions`** *(optional if using signed cookies instead — see Section 5)*
- id, user_id, created_at, expires_at

**`law_sources`**
- id, title (e.g. "Constitution of Kenya, 2010"), source_type (constitution | act | standing_order | other), official_url, last_verified_date (manual — track when you last confirmed this source is current)

**`law_chunks`**
- id, source_id (→ law_sources), section_reference (e.g. "Article 49(1)(a)"), chunk_text (kept under the 512-token embedding limit from Section 4.2, and ideally one coherent legal provision, not an arbitrary slice), embedding (vector(1024)), topic_tags (array: e.g. ["arrest", "search", "traffic_stop", "protest"])

**Why chunk by legal provision, not fixed token count:** a law clause has a
specific, bounded meaning. Splitting mid-clause produces chunks that sound
authoritative but are incomplete — exactly the hallucination risk this app
must avoid.

### 6.3 Ingestion pipeline (offline, run once + whenever corpus updates)

1. Source each law document as clean text (PDF-to-text from kenyalaw.org, manually reviewed for OCR errors — legal text cannot tolerate garbled extraction).
2. Split by legal structure (article/section boundaries) and enforce the 512-token embedding limit per chunk — if a provision is longer than that, split it at the nearest sub-clause boundary rather than mid-sentence.
3. Tag each chunk with topic(s).
4. Embed each chunk via `gemini-embedding-001` (Section 4.2).
5. Insert into `law_sources` / `law_chunks`.
6. Spot-check: pull 10 random chunks and manually verify the citation reference matches the actual text.
7. Update the README changelog (Section 0) with corpus version/date.

---

## 7. Request Flow (what happens on each user question)

1. **Verify session** — reject unauthenticated requests before any other work.
2. **Validate** — Zod schema validates the incoming question (non-empty, length cap).
3. **Classify** — keyword matching first, then a fast model call (`openai/gpt-oss-20b`) against `topic_tags` determines the category: traffic stop, arrest, search, protest/assembly, detention, general rights, or "unclear." If unclear, ask one clarifying question rather than guessing.
3a. **Log** — write one row to `question_logs` (user_id, category, timestamp) for the usage dashboard (Section 13). This should not block or slow the response — fire-and-forget or do it after the response streams.
4. **Embed the query** using `gemini-embedding-001` with task type RETRIEVAL_QUERY — same model as ingestion, non-negotiable.
5. **Retrieve** — vector similarity search against `law_chunks`, optionally filtered/boosted by the topic tag from step 3. Retrieve top 5–8 chunks, not just the closest match.
6. **Grounding check** — confirm retrieved chunks clear a similarity threshold before generating. If nothing qualifies, return a clear "I don't have a confident answer from the law I have access to" response instead of letting the model answer from general knowledge. This is the single most important safety gate in the system.
7. **Build the prompt** — system instructions that explicitly forbid answering beyond the provided context, plus the retrieved chunks with citations, plus the user's question.
8. **Generate** — call Groq with `openai/gpt-oss-120b` as primary and the fallback chain from Section 4.1. Request strict structured output (Section 9); then validate and stream sections.
9. **Validate output** — Zod parses the response. On failure, retry once with a stricter instruction; on a second failure, return a safe "couldn't generate a reliable answer" message.
10. **Stream to client.**

---

## 8. Abuse & Cost Protection

Now that auth exists, protection is layered:
- Per-user rate limiting on `/api/ask` (tie limits to the session/user id, not just IP) — this also gives you visibility into which tester is using the most quota.
- Still keep a basic IP-based limit as a secondary layer (covers shared accounts and credential leaks).
- Hard max length on the question input.
- Hard cap on retrieved-chunk count and generated-answer token length.
- If testers start hitting Groq rate limits, the paid tier charges per token at modest rates — the cheapest fix since quotas are per-account, not per-seat.

---

## 9. Answer Structure (the Zod schema shape, described conceptually)

- `situation_summary` — one line restating what the user is facing, in plain language.
- `your_rights` — short list of applicable rights, each with its source citation (e.g. "You have the right to remain silent — Constitution Art. 49(1)(b)").
- `what_they_can_legally_do` — what the officer/official is actually permitted to do, with citation.
- `what_you_can_do` — concrete, practical next steps.
- `if_things_go_wrong` — how and where to report misconduct (IPOA contact process).
- `sources` — full list of law/article/section references used, rendered as clickable badges.
- `confidence_note` — present only when the grounding check (Section 7, step 6) found thin or borderline coverage.

---

## 10. UI Structure (shadcn components, mapped to purpose)

- **Signup page** — plain email + password fields, error states via sonner; **Login page** — email + password.
- **Landing/hero** (post-login) — explains the tool, the disclaimer, and quick-scenario buttons (traffic stop / arrest / search / protest / detention).
- **Chat area** — question input, streamed answer rendered in the structured sections from Section 9.
- **Skeleton** components while retrieval + generation are in progress — one skeleton per answer section.
- **Badge** components for each citation in `sources`.
- **Tooltip** components on flagged legal jargon (optional enhancement).
- **Sonner** toasts for: login errors, rate limit hit, retrieval found nothing confident, network/API failure.
- Persistent (closeable) disclaimer banner: "This is legal information, not legal advice. For a real legal problem, consult a lawyer or contact [Kenyan legal aid resource]."

---

## 11. Build Order (recommended sequence for the coding agent)

1. Set up Postgres + pgvector, create the full schema from Section 6.2 (including auth, role, and `question_logs` tables).
2. Build auth: plain credentials signup, login, session handling, route protection middleware, role check for admin routes. Seed the admin account from Section 12.
3. Build the ingestion script (Section 6.3) respecting the 512-token chunk constraint, then run it against the small real seed corpus from Section 14 (not the full six-document corpus yet) so the rest of the build has real data to work against immediately.
4. Build `/api/ask` through retrieval only (Section 7, steps 1–5, including the logging step) and confirm retrieval quality by hand against the seed corpus before adding generation.
5. Add the grounding check and generation step (Section 7, steps 6–9), define the Zod answer schema (Section 9).
6. Build the chat UI (Section 10), wire it to the streaming API.
7. Build the admin upload flow (Section 12) and the usage dashboard (Section 13).
8. Add per-user + IP rate limiting (Section 8).
9. In parallel with the above (this is the slow, manual track): source and clean the full law corpus (Section 6.1). Once ready, load it via the admin upload flow from step 7 rather than a fresh CLI run, to prove that path works under real conditions.
10. Do a focused QA pass hunting for confident-but-wrong answers on edge cases (e.g. "can they search my phone without a warrant," "do I have to answer questions during a stop").
11. At every step above: update `README.md` per Section 0 before moving on.

---

## 12. Admin Role & Document Upload

The law corpus doesn't have to be fully sourced before the rest of the
system is built — see Section 14 for a dummy-data approach that lets you
build and test everything else in parallel while you gather the real
documents. This section covers how the real corpus gets in once it's ready.

**Seed one admin account:**
- Email: `alexnjoroge@gmail.com`
- Password: `Password@123`

Seed this via a one-time script (or a migration run once), which hashes the
password before writing it — **never store or commit the plaintext password
anywhere in the repo.** Put it in `.env.local` (e.g. `ADMIN_SEED_EMAIL`,
`ADMIN_SEED_PASSWORD`) and have the seed script read from there, so the
actual credential only lives in a gitignored file on your machine. This is a
personal test account, not a production credential, but the habit is worth
building now — change this password before this ever becomes public-facing.

**Admin-only upload flow:**
- A route/page (e.g. `/admin/upload`) visible and usable only when `session.user.role === 'admin'` — every other role gets a 403, not just a hidden nav link.
- Upload form: source title, source type (constitution / act / standing_order / other), official URL, and the document file or pasted text.
- On submit, this runs the same pipeline as the offline ingestion script (Section 6.3) — split by legal structure respecting the ~2,048-token embedding limit, embed each chunk via `gemini-embedding-001`, write to `law_sources`/`law_chunks` — just triggered from the UI instead of a CLI script, so you don't need terminal access to add a document later.
- Show a simple success/failure summary after processing (e.g. "Added 'Traffic Act (Cap 403)' — 42 chunks created"), via sonner toast.
- Keep the standalone CLI ingestion script too (Section 6.3) — it's still the right tool for bulk-loading the initial corpus in one pass; the admin upload UI is for adding or updating individual documents afterward.

---

## 13. Usage Dashboard (admin-only)

A page at e.g. `/admin/dashboard`, same role gate as Section 12.

**What it shows, sourced from `question_logs`:**
- Total questions asked (all-time, plus a simple filter for last 7/30 days).
- Breakdown by category — a simple bar/count list is enough for v1 (traffic_stop, arrest, search, protest, detention, general_rights, unclear) — this tells you which legal areas people actually need help with, which should drive where you expand the corpus next.
- Questions-per-day over time, to see usage trends as you add testers.
- Count of "unclear" classifications specifically — a high number here signals the classifier or quick-scenario buttons need work.

Since `question_logs` deliberately doesn't store question text (Section 6.2),
this dashboard shows patterns, not individual conversations — keep it that
way; resist the urge to add a "view recent questions" feed later without
reconsidering the privacy tradeoff first.

---

## 14. Dummy/Seed Corpus for Testing (do this before the real corpus is ready)

You don't need the full six-document corpus from Section 6.1 sourced and
cleaned before you can build and test the rest of the system. Two ways to
unblock yourself now:

**Recommended: a small *real* subset, not fake content.**
Hand-copy a handful of the most commonly-needed provisions — these are short,
well-known, and already in plain-enough language:
- Constitution Art. 49 (rights of arrested persons) — the single most useful section for this app
- Constitution Art. 29 (security of the person)
- A couple of Traffic Act sections on what a traffic officer can request at a stop
That's maybe 5–10 chunks total. Run them through the real ingestion pipeline
(Section 6.3) exactly as you would the full corpus. This gives you genuinely
correct answers for the handful of scenarios it covers, lets you test
retrieval quality, grounding, and the admin upload flow end-to-end, and
**none of it is throwaway work** — it's just the first slice of the real
corpus rather than placeholder text you'll delete later.

**Alternative, if even that is too slow right now: synthetic placeholder
content.** Write a few obviously-fake "law" entries (e.g. a made-up
"Section 1: Testing Provision" with nonsense text) purely to verify the
pipeline mechanics — ingestion runs, retrieval returns something, generation
produces structured output. This proves the system wiring is correct faster,
but **it must never be reachable from the live chat UI** — gate it behind a
`source_type = 'test'` flag that's excluded from retrieval by default, or
delete it before any real tester logs in, so a fake citation never gets
shown to someone trying to find out their actual rights.

For either approach: update the README changelog (Section 0) noting which
of the two you used and what's covered, so it's obvious later which answers
are backed by real law and which were test-only.

---

## 15. Known Risks to Flag to the User and Design Around

- Laws and their interpretation change; a static corpus will drift out of date. The `last_verified_date` field (Section 6.2) exists so the UI can eventually show "law verified as of [date]."
- A confidently wrong answer in this domain is worse than no answer — the grounding check (Section 7) and Zod output validation (Section 9) are the core safety mechanism of the product, not optional hardening.
- Groq deprecates models with short notice and Gemini's free-tier quotas shift — recheck the model IDs in Section 4 monthly, and keep the fallback array populated so a sudden withdrawal doesn't break the app outright.
- This is informational, not representation. The disclaimer and the IPOA reporting pathway are part of the product, not boilerplate to minimize.