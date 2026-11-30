# Sheria Bot

A web app that lets a Kenyan ask plain-language legal questions ("can the officer search my car without a warrant?") and get a grounded answer sourced directly from Kenyan law — the Constitution, the Traffic Act, the National Police Service Act, IPOA Act, and related statutes. Retrieval is hybrid (pgvector + full-text, fused with RRF and optionally reranked); generation uses Groq with Gemini and OpenRouter fallbacks; every claim is supposed to cite its article/section. **This is legal information, not legal advice.**

See `Blueprint.md` (spec / build order), `Roadmap.md` (phase-by-phase explanation, testing checklist and next steps), `Design.md` (visual system: warm cream/terracotta editorial aesthetic), `eval/questions.json` (the golden eval set), and the phase changelog at the bottom.

---

## System architecture

```mermaid
flowchart TB
  subgraph Browser["Browser"]
    UI["Chat UI<br/>live stage trail · local history · citations"]
    AdminUI["Admin UI<br/>upload · corpus list · dashboard"]
  end

  subgraph Next["Next.js 16 App Router"]
    Proxy["proxy.ts<br/>optimistic cookie gate"]
    Auth["/api/auth/*<br/>signup · login · logout · me"]
    Ask["/api/ask<br/>auth + Zod + rate limit"]
    Admin["/admin/* + /api/admin/*<br/>upload · sources · dashboard"]
    Pipeline["Ask pipeline<br/>classify → embed → retrieve<br/>→ ground → generate → validate"]
  end

  subgraph Data["Data layer"]
    PG[("Postgres + pgvector<br/>users · sessions · law_sources<br/>law_chunks · question_logs<br/>generation_logs · rate_limits<br/>answer_cache")]
  end

  subgraph Providers["Model providers"]
    Gemini["Gemini API<br/>gemini-embedding-001 · 768-d<br/>3.5 Flash Lite fallback chat"]
    Groq["Groq API<br/>gpt-oss generation + classifier"]
    OpenRouter["OpenRouter<br/>:free fallback chat"]
  end

  UI --> Proxy --> Ask --> Pipeline
  AdminUI --> Admin
  UI --> Auth
  Auth --> PG
  Admin --> PG
  Pipeline --> PG
  Pipeline -->|"embed query"| Gemini
  Pipeline -->|"strict JSON schema"| Groq
  Pipeline -->|"JSON mode fallback"| Gemini
  Pipeline -->|"JSON mode fallback"| OpenRouter
```

| Component | File | Role |
|---|---|---|
| Auth gate (edge) | `proxy.ts` | Optimistic cookie-presence redirect only; handlers re-verify |
| Auth (server) | `lib/auth.ts`, `app/api/auth/*` | bcrypt credentials, DB sessions, 401/403 guards |
| Ask route | `app/api/ask/route.ts` | Session → Zod → Postgres limits → saved-conversation memory → pipeline → NDJSON |
| Ask pipeline | `lib/ask-pipeline.ts` | Cache/rewrite → classify → retrieve → ground/clarify → generate → verify → log; emits live stage events |
| Chat UI | `components/chat-area.tsx`, `chat-sidebar.tsx`, `chat-message.tsx`, `thinking-trace.tsx`, `chat-types.ts` | Full-height workspace: live stage trail, local conversation sidebar, copy/export/retry/stop, follow-ups, auto-scroll |
| Memory rewrite | `lib/rewrite.ts` | Up to 3 prior {question, summary} turns → standalone retrieval question |
| Saved conversations | `lib/conversations.ts`, `app/api/conversations/*` | Account-scoped chat history, `MEMORY_MAX_TURNS` context, cascade delete |
| Answer cache | `lib/answer-cache.ts` | Standalone verified answers keyed by question + corpus version |
| Classifier | `lib/classify.ts` | Keyword-first category, cheap Groq fallback |
| Retrieval | `lib/retrieval.ts` | Hybrid vector + full-text + citation shortcut, RRF, best-of floor, diversity |
| Reranker | `lib/rerank.ts` | Jina/Cohere/LLM/none; RRF fallback on any failure |
| Embeddings | `lib/embedding.ts` | Gemini `batchEmbedContents` (document + query task types) |
| Generation (Groq) | `lib/groq.ts` | Groq chat, strict JSON schema, fallback chain, 429 handling |
| Generation chain | `lib/generate.ts` | Groq → Gemini Flash Lite → OpenRouter `:free`, JSON mode + Zod |
| Generation logs | `generation_logs`, `app/admin/dashboard/page.tsx` | Provider/model/token counts only (no question text) |
| Rate limits | `lib/rate-limiter.ts`, `rate_limits` | Postgres counters for user/IP/shared provider budgets |
| Timing logs | `lib/ask-pipeline.ts` | Per-stage ms/provider/model, no question text |
| Answer contract | `lib/answer-schema.ts` | Zod schema + safe refusal/failure answers |
| Citation matching | `lib/citations.ts` | Normalization + source/provision matching |
| Citation verifier | `lib/verify-answer.ts` | Drops unretrieved citations, rebuilds sources, lexical support check |
| Indexing | `lib/chunker.ts`, `lib/ingest.ts` | Front matter, provision chunking, embed + replace-by-title insert |
| CLI ingest | `scripts/ingest.ts` | Bulk `corpus/*.md` load + random spot-check |
| Admin upload | `app/api/admin/upload/route.ts` | Same pipeline, single document |
| Eval | `scripts/eval.ts`, `eval/questions.json` | hit@K, refusal, citation, latency, token metrics |
| Migrations | `db/schema.sql`, `db/migrations/*`, `scripts/db/migrate.ts` | Idempotent schema + pgvector + FTS |
| Seed | `scripts/db/seed.ts` | Admin account from env only |

### Data model

```mermaid
erDiagram
  users ||--o{ sessions : "has"
  users ||--o{ question_logs : "generates"
  users ||--o{ generation_logs : "triggers"
  users ||--o{ conversations : "saves"
  conversations ||--o{ conversation_turns : "contains"
  law_sources ||--o{ law_chunks : "contains"

  users {
    uuid id PK
    text email UK
    text password_hash
    text role
    timestamptz created_at
  }
  sessions {
    uuid id PK
    uuid user_id FK
    text token_hash UK
    timestamptz expires_at
  }
  law_sources {
    uuid id PK
    text title
    text source_type
    text official_url
    date last_verified_date
  }
  law_chunks {
    uuid id PK
    uuid source_id FK
    text section_reference
    text chunk_text
    vector embedding
    text_array topic_tags
    text content_hash
    tsvector search_vector
  }
  question_logs {
    uuid id PK
    uuid user_id FK
    text category
    timestamptz created_at
  }
  generation_logs {
    uuid id PK
    uuid user_id FK
    text category
    text provider
    text model
    text status
    int total_tokens
    int latency_ms
    timestamptz created_at
  }
  rate_limits {
    text key PK
    timestamptz window_start PK
    int count
  }
  answer_cache {
    text key PK
    jsonb answer
    text category
    text corpus_version
    timestamptz expires_at
  }
  conversations {
    uuid id PK
    uuid user_id FK
    text title
    timestamptz created_at
    timestamptz updated_at
  }
  conversation_turns {
    uuid id PK
    uuid conversation_id FK
    text client_turn_id
    text question
    jsonb answer
    text category
    text outcome
    timestamptz created_at
  }
```

`conversations` / `conversation_turns` store the signed-in user's saved chats so they can be reopened and referenced by later turns; every query is scoped by `user_id`, and deleting a conversation cascades its turns. `question_logs` still stores **category only** and `generation_logs` still stores provider/model/token metadata only. `answer_cache` stores answers only for standalone questions and is keyed by normalized question + corpus version.

---

## Indexing pipeline (document ingestion)

```mermaid
flowchart LR
  P["corpus-pdf/*.pdf<br/>manually downloaded"] --> P2["scripts/pdf-to-md.ts<br/>extract · clean · detect headings"]
  P2 --> D["corpus/drafts/*.md<br/>DRAFT — human review"]
  D -->|"review + fill last_verified"| A["corpus/*.md<br/>HTML front matter"]
  A --> B["parseCorpusFile<br/>validate title + source_type"]
  B --> C["splitProvisions<br/>heading = citation"]
  C --> D2{"body ≤ 2/3 of hard cap?"}
  D2 -->|yes| E["single chunk"]
  D2 -->|no| F["packProvision<br/>sub-clause breaks · hard cap"]
  E --> G["per-chunk topic tags<br/>+ document tags"]
  F --> G
  G --> H["Gemini batchEmbedContents<br/>RETRIEVAL_DOCUMENT · 768-d"]
  H --> I[("law_sources + law_chunks<br/>transaction · content_hash")]
  I --> J["spot check<br/>pnpm ingest --check"]
```

1. **PDF → draft markdown (optional, offline).** `pnpm pdf:convert` extracts each `corpus-pdf/*.pdf`, strips headers/footers and page numbers, fixes OCR artefacts and line-end hyphenation, detects Article/Section/Part/Chapter/Schedule headings, and writes `corpus/drafts/*.md` plus `_report.json`. It never ingests. The report lists provision count, longest provision, possible numbering gaps, duplicates and suspicious text. Drafts are excluded from ingestion until a human reviews them and moves them into `corpus/`.
2. **Corpus as reviewed markdown.** Each `corpus/*.md` file starts with an HTML-comment header (`title`, `source_type`, `official_url`, `last_verified`, `corpus_version`, `tags`). Kenya Law forbids automated scraping, so documents are downloaded and cleaned by hand.
3. **Parse** (`parseCorpusFile`) strips the header, validates the source type, and keeps the body.
4. **Chunk by legal structure** (`splitProvisions`): every markdown heading or bare `Article N` / `Section N` / `Part` / `Schedule` heading starts a new provision. The heading text becomes the citation. Provisions over two-thirds of the hard cap are packed at `(n)` sub-clause boundaries, then at sentence boundaries only as a last resort, and labelled `(part n/m)`.
5. **Budgets are characters, not tokens** — default target 1,400 chars (`CHUNK_TARGET_CHARS`), hard cap 2,400 chars (`CHUNK_HARD_CAP_CHARS`), comfortably inside Gemini's 2,048-token input limit.
6. **Tags are per chunk** (`lib/tagging.ts`): topics inferred from the provision heading + body (`arrest`, `search`, `traffic_stop`, `protest`, `detention`, `complaint`, `general_rights`), merged with document-level tags and normalised/deduplicated. Caps at three inferred topics per chunk.
7. **Embed** in batches of 100 with `RETRIEVAL_DOCUMENT` and `outputDimensionality=EMBEDDING_DIM` (768).
8. **Persist safely** — embeddings are computed *before* the transaction. Inside one transaction, delete any `law_sources` rows with the same title (their chunks cascade), insert the new source, and bulk-insert every chunk in one `jsonb_to_recordset` statement. Postgres maintains the generated `search_vector` for hybrid retrieval. A failed embedding, duplicate heading or failed transaction leaves the previous document untouched. Re-running the CLI is therefore idempotent: 4 sources / 24 chunks stays 4/24, not 8/48.
9. **Verify** with printed first/middle/last previews at ingest and `pnpm ingest --check` for 10 random chunks.

Current corpus: **4 sources / 24 chunks**. `pgvector` column is `vector(768)`. The four full PDFs are converted into **979 draft provisions** in `corpus/drafts/` awaiting manual review; they are not ingested yet.

---

## Retrieval + generation pipeline

```mermaid
sequenceDiagram
  autonumber
  participant C as Chat UI
  participant R as /api/ask
  participant DB as Postgres + pgvector
  participant G as Gemini
  participant L as Groq

  C->>R: POST { question, history ≤ 3 }
  R->>R: session check + Zod + Postgres rate limits
  R->>R: cache hit? · rewrite follow-up if history
  R->>R: classify (keywords → gpt-oss-20b)
  R->>G: embed query (RETRIEVAL_QUERY)
  G-->>R: 768-d vector
  R->>DB: vector top-15 + full-text top-15 + citation shortcut
  DB-->>R: candidates
  R->>R: RRF k=60 → rerank 12 → best-of floor → diversity → final 4
  R->>R: unclear/ambiguous? → one clarifying question
  alt no candidate clears the best-of floor
    R-->>C: NDJSON structured refusal (zero LLM calls)
  else grounded
    R->>L: Groq strict JSON → Gemini → OpenRouter
    L-->>R: answer JSON
    R->>R: Zod validation (one repair retry)
    R->>R: citation verification (drop / one repair)
    R-->>C: NDJSON meta → sections → done
  end
```

1. **Auth** — `requireUserApi()` rejects with 401 before any quota is spent.
2. **Validate** — `askSchema` requires a 3–1000 character question and optionally up to 3 history turns of `{question ≤500, situation_summary ≤500}`. No full answers are accepted.
3. **Rate limit** — Postgres-backed counters for per-user minute/day, per-IP minute/day, shared Groq request/token budgets and shared Gemini request budgets. A breach returns 429 with `Retry-After`.
3a. **Cache lookup** — standalone questions (no history) are looked up by normalized question + current `corpus_version`. A hit returns the stored verified answer and still writes one `question_logs` category row; refusals/failures are never cached.
3b. **Rewrite** — with history, a cheap classifier-model call turns the follow-up into a standalone retrieval question. A rewrite failure falls back to the original follow-up; the final prompt still receives the short history. No history means no call.
4. **Classify** — keyword scoring first (including basic Sheng/Swahili traffic/arrest/search terms); only inconclusive questions call `CLASSIFIER_MODEL`, whose enum now includes `unclear`. A provider outage falls back to `general_rights` rather than clarifying every question.
5. **Log (question)** — one `question_logs` row after retrieval with the final category (`unclear` when the clarification path fires). No question text is stored.
6. **Embed** — same Gemini model, `RETRIEVAL_QUERY`, with a dimension guard.
7. **Retrieve (hybrid)** — vector top-15 (`RETRIEVE_VECTOR_K`), full-text top-15 (`RETRIEVE_TEXT_K`) over the generated `search_vector`, and an explicit-citation shortcut (`Article 49`, `section 29 CPC`, `Cap 75`). The three ranked lists are merged with Reciprocal Rank Fusion (`RRF_K=60`) and trimmed to 12 fused candidates (`RETRIEVE_FUSED_K`). The topic-tag boost remains a small additive term on the vector ordering (`TOPIC_TAG_BOOST=0.02`).
8. **Rerank + ground** — an optional provider-agnostic reranker (Jina/Cohere/LLM/none) reorders the 12 candidates; any error or missing key falls back silently to RRF order. A candidate survives if **either** `similarity >= MIN_SIMILARITY` (0.625) **or** `rerankScore >= MIN_RERANK_SCORE` (0.30). Sibling `(part n/m)` chunks are capped per provision for diversity, then the final `RETRIEVE_FINAL_K=4` are taken. Zero survivors → structured refusal, no generation call. The floor is applied before the final slice, so a boosted low-score chunk can never occupy a slot and then be filtered out.
9. **Clarify** — if the classifier returned `unclear`, or a `general_rights` question is within `RETRIEVAL_AMBIGUITY_MARGIN` of the floor / a near-tie, return **one** clarifying question and make **zero** generation calls. The category is logged as `unclear`.
10. **Generate** — the prompt contains the grounded excerpts with exact `CITATION:` lines plus the short conversation context. The provider chain is Groq `gpt-oss-120b` → Groq `gpt-oss-20b` → Gemini Flash Lite → OpenRouter `:free`; Groq uses strict `json_schema`, the others use JSON mode plus the same Zod validation. Budget: `CHAT_MAX_COMPLETION_TOKENS=1200`, `CHAT_REASONING_EFFORT=low` for gpt-oss, `GEMINI_MAX_OUTPUT_TOKENS=2048`, `GEMINI_THINKING_LEVEL=LOW`.
11. **Validate + verify + stream** — Zod checks the answer contract; one stricter retry, then a safe failure answer. `lib/verify-answer.ts` drops unretrieved claims/sources and may do one repair call; verified sections are emitted as NDJSON and rendered by `components/chat-area.tsx`. Stage events (`cache → understand → search → ground → write → verify`) are streamed from `lib/ask-pipeline.ts` as they happen, so the UI shows live progress during retrieval and generation; an 8s ping keeps the connection alive.
12. **Log (generation)** — provider, model, status, token counts and latency go to `generation_logs`; no question or answer text.
13. **Cache store** — only a standalone, verified success is written to `answer_cache` with the current corpus version and TTL. Refusals, clarifications and failures are never stored.
14. **Timing** — a `[ask] timing` line records rewrite/classify/retrieve/generate/total ms and provider/model, never the question.

The pipeline is fully wired through citation verification. Remaining weaknesses are the conservative 0.625 floor (one borderline traffic question is refused), the reranker key, and the full-corpus recalibration; the 24-chunk seed subset is what the eval measures.

### Reranker providers

`RERANK_PROVIDER` selects the cross-encoder:

| Provider | Free-tier limits (checked 2026-11-28) | Notes |
|---|---|---|
| `jina` (default) | 10M free tokens, 100 RPM / 100K TPM; `jina-reranker-v3.5` has a 131K context | Free tier is non-commercial CC-BY-NC; set `JINA_API_KEY` |
| `cohere` | Trial key: 1,000 API calls/month, 10 RPM on Rerank, up to 100 docs/search | Set `COHERE_API_KEY` |
| `llm` | Uses the cheap Groq classifier model; counts against the Groq token budget | Only when Groq quota allows |
| `none` | — | Pure hybrid + RRF |

Any missing key, HTTP error or timeout logs a throttled warning and falls back to RRF order; the grounding gate then uses vector similarity only. The recorded Phase 3 baseline ran with **no Jina/Cohere key**, so it measures hybrid + RRF + the 0.625 floor, not reranking. `MIN_RERANK_SCORE=0.30` is therefore provisional until a reranker key is added and the eval is rerun.

### Generation providers

`lib/generate.ts` tries, in order:

1. Groq primary (`CHAT_MODEL_PRIMARY`, strict `json_schema`)
2. Groq fallbacks (`CHAT_MODEL_FALLBACKS`, strict `json_schema`)
3. Gemini Flash Lite (`GEMINI_CHAT_MODEL=gemini-3.5-flash-lite`, JSON mode + `responseSchema`)
4. OpenRouter `:free` (`OPENROUTER_CHAT_MODEL`, JSON mode)

- Groq uses `max_completion_tokens` (`CHAT_MAX_COMPLETION_TOKENS=1200`) and `reasoning_effort=low` for gpt-oss.
- Gemini uses `GEMINI_MAX_OUTPUT_TOKENS=2048` and `GEMINI_THINKING_LEVEL=LOW` so thinking tokens do not truncate the JSON; it validates through the same Zod contract and one repair retry.
- OpenRouter uses `response_format: json_object`; if a free model rejects it, the client retries once without the format and parses the JSON from the text.
- 429/5xx waits honor `Retry-After` / `retryDelay`. A short wait is retried once; a long wait falls through to the next provider. No tight loops.
- Every successful/failed generation writes `generation_logs` (provider, model, status, tokens, latency) for the admin dashboard. No question or answer text is stored.

**Current provider state:** the configured `GROQ_API_KEY` is expired, so the full Phase 4 eval generated through **Gemini 3.5 Flash Lite**. OpenRouter is unconfigured. The classifier still uses Groq only, so non-keyword questions fall back to `general_rights` while Groq is down; the keyword lexicon covers the common English/Sheng/Swahili scenarios. Recheck the model IDs monthly; all are env-configurable.

### Citation verification

After Zod validation and **before streaming**, `lib/verify-answer.ts` checks every claim and every `sources` entry against the final grounded chunks:

- Citations are normalized (case, whitespace, dashes) and matched by source family + base provision key, so `Article 49(1)(b)` matches the retrieved `Article 49` chunk.
- A claim whose citation is not in the retrieved set is dropped. Unsupported `sources` entries are removed. The source list is rebuilt from surviving claims + validated original sources.
- If every claim is dropped, or the rebuilt source list is empty, the pipeline withholds the answer and returns `CITATION_FAILED_ANSWER` with `done: citation_failed` — the unverified answer is never streamed.
- When unsupported citations exist, one repair retry is allowed (`CITATION_REPAIR_ENABLED=true`). The repair prompt lists the missing citations and asks the model to use only the `CITATION:` lines. The pipeline keeps the better of the original and repair based on unsupported count / surviving claims.
- A lightweight lexical-support check tokenizes the claim and cited chunk, removes stopwords, applies a conservative suffix stem, and flags claims below `CITATION_SUPPORT_MIN_OVERLAP=0.15`. Weak support is recorded in `confidence_note`; it does not drop the claim.
- The verifier exposes `totalCitations`, `validCitations`, `droppedClaims`, `unsupportedSources`, `weakClaims`, `repaired` and `validity` in diagnostics; the eval uses these for the citation-validity metric.

On the 2026-11-28 full eval the verifier found **3/3 valid citations** on the sampled answer and **100% validity across 23 generated answers**, with no drops or repair calls. Citation matching is intentionally more lenient than character-exact: a sub-clause citation is accepted when its base provision was retrieved; it does not verify the sub-clause number itself.

### Conversation memory (Phase 6 + Phase 9.1)

- **Saved chats (Phase 9.1).** `conversations` + `conversation_turns` store the signed-in user's chats so the sidebar survives a refresh, a new browser/device can restore them, and later turns can reference earlier ones. The client keeps a localStorage mirror for instant rendering and offline fallback; the server is authoritative.
- **Memory context.** When the client sends a `conversationId`, the server ignores the client `history` array and loads up to `MEMORY_MAX_TURNS` (default **10**) prior **successful** turns as `{question, situation_summary}` — never full answers. The client `history` array (max 3) remains the fallback for the first turn of a not-yet-synced local conversation.
- With history, a short structured rewrite (`lib/rewrite.ts`, `REWRITE_MAX_TOKENS=200`) turns the follow-up into a standalone question for classification and retrieval. It now uses the same cross-provider chain as generation (Groq → Gemini Flash Lite → OpenRouter), so a failed Groq key no longer disables follow-ups. If every provider fails, the original follow-up is used.
- The final answer prompt receives the short summary history for context.
- **Saving.** After a completed answer, the client appends the turn to `/api/conversations/:id/turns` using a stable `clientTurnId`, so retries are idempotent. Prior unsynced local turns are backfilled on the first save.
- **Deleting.** Per-conversation delete and “Clear all chats” call `/api/conversations` and cascade the turns; the local mirror is cleared too. Deleting is a two-step confirm in the sidebar.
- `question_logs` and `generation_logs` remain text-free; the saved conversation tables are the only place question/answer text lives, and only for signed-in users who can delete it.

### Rate limiting & caching (Phase 7)

**Rate limits** now live in Postgres (`rate_limits`), so they survive serverless instances:

- Keys: `user:<id>:minute|day`, `ip:<ip>:minute|day`, `global:groq:requests:minute|day`, `global:groq:tokens:minute|day`, `global:gemini:requests:minute|day`.
- Increments use `INSERT ... ON CONFLICT DO UPDATE SET count = count + ...`, so concurrent requests cannot race past a limit.
- A breach returns 429 with `Retry-After`. The route’s error message is sonner-friendly.
- Shared Groq token budgets reserve a conservative estimate (`GROQ_ESTIMATED_TOKENS_PER_REQUEST=3000`) before generation; actual usage is still logged separately.
- A database outage fails open (with a server log) rather than taking the app down; provider clients still honor 429s.
- Old windows are deleted opportunistically (1% of requests), so no cron is required.

**Answer cache** (`answer_cache`):

- Only standalone questions (no history) are eligible. Key = SHA-256(normalized question + current `corpus_version`).
- Only verified successful answers are stored; refusals, clarifications and failures are never cached.
- A cache hit skips rewrite/classification/retrieval/generation but still writes the `question_logs` category row; no generation log is written.
- TTL `ANSWER_CACHE_TTL_HOURS=24`; a corpus re-ingestion changes `corpus_version` and therefore the key, so old entries cannot be served.
- The eval disables the cache (`useCache:false`) so retrieval/generation metrics stay honest.

### Deploy readiness (Phase 8)

- `app/api/ask` uses `maxDuration=60`; the observed full-pipeline average is ~2.9–3.5 s and the slowest stage is generation. This fits Vercel Hobby/Pro.
- `app/api/admin/upload` uses `maxDuration=120`. Hobby caps Node functions at 60 s; use Pro/Fluid Compute for large single documents, or bulk-load via `pnpm ingest` (recommended).
- Run `pnpm db:migrate` on deploy; it applies `schema.sql` plus migrations 001–006 and records them in `schema_migrations`.
- Put all `.env.example` values into the hosting provider’s environment settings. `ADMIN_SEED_EMAIL`/`ADMIN_SEED_PASSWORD` are only for `pnpm db:seed`; rotate the admin password by updating the env value and re-running the seed.
- `[ask] timing` logs rewrite/classify/retrieve/generate/total ms and provider/model (never question text). Set `TIMING_LOGS=false` to silence them.
- No separate cron is required: rate-limit and cache cleanup are opportunistic. A dashboard cron can be added later without changing the request path.

---

## Stack

- Next.js 16.4.2 App Router + TypeScript, pnpm
- Tailwind v4 + shadcn (radix-maia style, remixicon icons)
- Neon Postgres + pgvector (`law_chunks.embedding vector(768)`)
- Zod for request + LLM output validation
- sonner for toasts
- `unpdf` for offline PDF → draft markdown extraction (dev dependency)
- Hand-written pipeline — **no LangChain / orchestration framework**

## Setup

1. Copy `.env.example` → `.env` and fill in: Neon pooled `DATABASE_URL`, `GROQ_API_KEY` (generation + classification; key starts with `gsk_`), `GEMINI_API_KEY` (embeddings + Gemini fallback chat — free tier), and `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD`. Optionally add `JINA_API_KEY` (default reranker), `COHERE_API_KEY`, and `OPENROUTER_API_KEY`; missing providers are skipped.
2. `pnpm install`
3. `pnpm db:migrate` — applies `db/schema.sql` plus `db/migrations/*.sql` (idempotent; tracked in `schema_migrations`).
4. `pnpm db:seed` — upserts the admin account from env vars.
5. *(Optional, when adding new law)* `pnpm pdf:convert` — turns `corpus-pdf/*.pdf` into review drafts in `corpus/drafts/` and prints a report. Review the drafts, fill `last_verified`, then move them into `corpus/`. Drafts are never ingested from `corpus/drafts/`.
6. `pnpm ingest` — ingests top-level `corpus/*.md` into `law_sources` / `law_chunks` (requires `GEMINI_API_KEY`). Re-running replaces each title atomically after embeddings succeed. `pnpm ingest --check` spot-checks 10 random chunks.
7. `pnpm eval --retrieval-only` for retrieval metrics, or `pnpm eval --delay-ms=3000` for the full pipeline (generation + citation validity + tokens). The full run is paced for provider free tiers.
8. `pnpm dev` → http://localhost:3000
9. `pnpm test` — chunker, citation, tagging, retry, RRF, reranker, generation-chain, unclear-path, citation-verifier, memory, rate-limit and cache tests (78 tests).

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | — | Neon pooled Postgres connection |
| `GROQ_API_KEY` | — | Generation + classification |
| `CHAT_MODEL_PRIMARY` | `openai/gpt-oss-120b` | Answer generation primary |
| `CHAT_MODEL_FALLBACKS` | `openai/gpt-oss-20b` | Comma-separated Groq fallback chain |
| `CLASSIFIER_MODEL` | `openai/gpt-oss-20b` | Inconclusive-question classifier |
| `CHAT_MAX_COMPLETION_TOKENS` | `1200` | Groq generation output cap |
| `CHAT_REASONING_EFFORT` | `low` | gpt-oss reasoning effort |
| `CLASSIFIER_MAX_TOKENS` | `800` | Classifier output cap |
| `GROQ_MAX_RETRY_WAIT_MS` | `15000` | Longest 429 wait retried inline |
| `GEMINI_API_KEY` | — | Embeddings + Gemini fallback chat |
| `GEMINI_CHAT_MODEL` | `gemini-3.5-flash-lite` | Cross-provider chat fallback |
| `GEMINI_MAX_OUTPUT_TOKENS` | `2048` | Gemini output cap (thinking shares it) |
| `GEMINI_THINKING_LEVEL` | `LOW` | Gemini thinking level |
| `OPENROUTER_API_KEY` | — | Last-resort chat fallback |
| `OPENROUTER_CHAT_MODEL` | `meta-llama/llama-3.3-70b-instruct:free` | OpenRouter `:free` model |
| `PROVIDER_MAX_RETRIES` | `1` | 429/5xx retries for Gemini/OpenRouter |
| `PROVIDER_RETRY_BASE_MS` | `1000` | Provider backoff base |
| `PROVIDER_MAX_RETRY_WAIT_MS` | `8000` | Longest inline fallback-provider wait |
| `PROVIDER_TIMEOUT_MS` | `30000` | Per-provider request timeout |
| `EMBEDDING_MODEL` | `gemini-embedding-001` | Embedding model |
| `EMBEDDING_DIM` | `768` | Matryoshka output dim; must match the column |
| `EMBEDDING_BATCH_SIZE` | `100` | Texts per Gemini batch call |
| `EMBEDDING_MAX_RETRIES` | `4` | Retries on Gemini 429/5xx |
| `EMBEDDING_RETRY_BASE_MS` | `1000` | Base for exponential backoff |
| `EMBEDDING_MAX_RETRY_WAIT_MS` | `30000` | Longest inline Gemini wait |
| `CHUNK_TARGET_CHARS` | `1400` | Preferred chunk size |
| `CHUNK_HARD_CAP_CHARS` | `2400` | Hard chunk cap |
| `RETRIEVE_VECTOR_K` | `15` | Vector candidates |
| `RETRIEVE_TEXT_K` | `15` | Full-text candidates |
| `RETRIEVE_FUSED_K` | `12` | RRF candidates sent to the reranker |
| `RETRIEVE_FINAL_K` | `4` | Final chunks in the prompt |
| `RETRIEVE_MAX_PER_PROVISION` | `1` | Diversity cap for `(part n/m)` siblings |
| `RRF_K` | `60` | Reciprocal Rank Fusion constant |
| `CITATION_K` | `5` | Explicit-citation matches forced into the set |
| `RETRIEVAL_AMBIGUITY_MARGIN` | `0.005` | Clarify when a general-rights top score is this close to the floor |
| `RETRIEVAL_AMBIGUITY_GAP` | `0.003` | Clarify when the top two similarities are this close |
| `TOPIC_TAG_BOOST` | `0.02` | Additive cosine boost for tagged chunks |
| `MIN_SIMILARITY` | `0.625` | Vector grounding floor |
| `MIN_RERANK_SCORE` | `0.30` | Reranker grounding floor (either/or) |
| `RERANK_PROVIDER` | `jina` | `jina` / `cohere` / `llm` / `none` |
| `RERANK_TIMEOUT_MS` | `8000` | Reranker timeout before RRF fallback |
| `RERANK_LLM_MAX_TOKENS` | `800` | LLM reranker output cap |
| `JINA_API_KEY` | — | Jina reranker key (free tier) |
| `JINA_RERANK_MODEL` | `jina-reranker-v3.5` | Jina reranker model |
| `COHERE_API_KEY` | — | Cohere reranker key (trial) |
| `COHERE_RERANK_MODEL` | `rerank-v3.5` | Cohere reranker model |
| `CITATION_SUPPORT_MIN_OVERLAP` | `0.15` | Minimum lexical overlap before flagging weak support |
| `CITATION_REPAIR_ENABLED` | `true` | One regeneration when citations are unsupported |
| `REWRITE_MAX_TOKENS` | `200` | Follow-up rewrite output cap |
| `MEMORY_MAX_TURNS` | `10` | Prior saved turns fed back as memory (1–20) |
| `RATE_USER_PER_MINUTE` | `10` | Per-user minute limit |
| `RATE_USER_PER_DAY` | `60` | Per-user daily limit |
| `RATE_IP_PER_MINUTE` | `20` | Per-IP minute limit |
| `RATE_IP_PER_DAY` | `150` | Per-IP daily limit |
| `GROQ_GLOBAL_REQUESTS_PER_MINUTE` | `30` | Shared Groq request budget |
| `GROQ_GLOBAL_REQUESTS_PER_DAY` | `1000` | Shared Groq daily request budget |
| `GROQ_GLOBAL_TOKENS_PER_MINUTE` | `8000` | Shared Groq TPM budget |
| `GROQ_GLOBAL_TOKENS_PER_DAY` | `200000` | Shared Groq daily token budget |
| `GROQ_ESTIMATED_TOKENS_PER_REQUEST` | `3000` | Pre-flight token reservation |
| `GEMINI_GLOBAL_REQUESTS_PER_MINUTE` | `15` | Shared Gemini request budget |
| `GEMINI_GLOBAL_REQUESTS_PER_DAY` | `500` | Shared Gemini daily request budget |
| `ANSWER_CACHE_ENABLED` | `true` | Standalone-question cache |
| `ANSWER_CACHE_TTL_HOURS` | `24` | Cache TTL |
| `TIMING_LOGS` | `true` | Emit `[ask] timing` stage logs |
| `ADMIN_SEED_EMAIL` | — | Admin seed email (env only) |
| `ADMIN_SEED_PASSWORD` | — | Admin seed password (env only, never committed) |
| `EVAL_DELAY_MS` | `0` | Optional pacing between eval questions |

## Current feature status

> **Phase-by-phase explanation:** what was built in each step and why, the data flow, the eval history and the testing checklist are documented in `Roadmap.md`. This table is the quick status view.

| Feature | Status |
|---|---|
| Project scaffold (Next.js 16, Tailwind, shadcn, pnpm) | ✅ done |
| Env template + models: Groq (chat/classify) + Gemini (embed + fallback chat) + OpenRouter | ✅ done |
| DB schema + migration (pgvector, FTS tsvector, corpus metadata, generation logs, rate limits, cache, migrations runner) | ✅ Phase 1–7 |
| Seed: admin account (`pnpm db:seed`) | ✅ done |
| Auth (plain email+password signup, login, logout, DB sessions, `proxy.ts` gate) | ✅ done — tested |
| Groq + Gemini clients, law chunker, ingestion CLI | ✅ done — 24 chunks ingested |
| Seed corpus (Constitution Bill of Rights subset, NPS Act, Traffic Act, IPOA Act) | ✅ done — needs periodic re-verification vs kenyalaw.org |
| `/api/ask` retrieval → grounding → generation → verification pipeline | ✅ done — tested (grounded, refusal, 401, 403 paths) |
| Chat UI (login, quick scenarios, live progress, streamed structured answer, citations, local chats) | ✅ done — Phase 9 |
| Admin upload flow + usage dashboard | ✅ done — tested (upload, list, delete) |
| Admin upload tags, required `last_verified`, atomic replace-by-title | ✅ Phase 2 |
| Gemini embedding retry/backoff (429/5xx, Retry-After, retryDelay) | ✅ Phase 2 |
| Pipeline extraction with diagnostics | ✅ Phase 0 |
| Eval harness (`pnpm eval`) + 30-question golden set | ✅ Phase 0 — full pipeline baseline recorded via the Gemini fallback |
| Unit tests (chunker, citation, tagging, retry, RRF, rerank, generation, unclear, verifier, memory, limits, cache) | ✅ 78 passing |
| PDF → draft markdown converter + manifest + report | ✅ Phase 1 — 4 PDFs confirmed, 979 draft provisions generated |
| Per-chunk tags, corpus_version, content_hash, unique provision key | ✅ Phase 1 |
| Full PDF corpus reviewed and ingested | ⬜ pending manual review of `corpus/drafts/` |
| Safe idempotent ingestion (embed-first replace-by-title, batched inserts) | ✅ Phase 2 |
| Hybrid retrieval (vector + FTS + citation shortcut + RRF) | ✅ Phase 3 |
| Per-provision diversity (`(part n/m)` cap) | ✅ Phase 3 |
| Reranker providers (Jina/Cohere/LLM/none) + RRF fallback | ✅ Phase 3 — active once a key is configured |
| Best-of grounding floor recalibration (0.625 vector / 0.30 rerank) | ✅ Phase 3 |
| Recalibrate retrieval on the full corpus | ⬜ after draft review/ingestion |
| Cross-provider generation (Groq → Gemini Flash Lite → OpenRouter) | ✅ Phase 4 — Gemini path exercised |
| Generation budget (1200 Groq tokens, low reasoning, Gemini 2048/low thinking) | ✅ Phase 4 |
| Provider/model/token logging + dashboard section | ✅ Phase 4 |
| Real `unclear` classifier + ambiguity check + one clarifying question | ✅ Phase 4 |
| Mechanical citation verification (drop unretrieved citations, rebuild sources) | ✅ Phase 5 |
| One citation repair retry + lexical support check | ✅ Phase 5 |
| Stateless 3-turn client memory ({question, situation_summary} only) | ✅ Phase 6 |
| Account-saved conversations + 10-turn server memory (`MEMORY_MAX_TURNS`) | ✅ Phase 9.1 |
| Follow-up rewrite + “New conversation” reset | ✅ Phase 6 |
| Live NDJSON stage events + heartbeat pings before generation | ✅ Phase 9 |
| Chat workspace: local history sidebar, Stop, copy/export, follow-ups, build trace | ✅ Phase 9 |
| Postgres rate limits (user/IP/shared Groq + Gemini budgets) | ✅ Phase 7 |
| Standalone-question answer cache + corpus-version invalidation | ✅ Phase 7 |
| Stage timing logs + deploy notes | ✅ Phase 8 |
| `Roadmap.md` phase status + testing checklist | ✅ Phase 8 |
| Next.js 16.4.6 security upgrade | ✅ in `security/next-16.4.6` worktree — not merged into this checkout |

## Auth

Plain email + password signup (`/signup`) and login (`/login`), logout. DB sessions: a 32-byte token in an httpOnly cookie (`sheria_session`); only its SHA-256 hash is stored in `sessions`. `proxy.ts` does optimistic redirects; route handlers and server pages re-verify. Admin role via `users.role` — the admin account is seeded from `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD`, which live only in gitignored `.env`. There is no invite-code gate.

**Password rotation:** update `ADMIN_SEED_PASSWORD` and re-run `pnpm db:seed`. The plaintext never belongs in the repo, README, or Blueprint.

## Chat UI

- `/chat` is a full-height, two-column workspace: a local conversation sidebar on desktop (drawer on mobile), the transcript, and a sticky composer.
- `/api/ask` opens the NDJSON stream **before** running the pipeline and emits `stage` events (`cache → understand → search → ground → write → verify`) plus an 8-second `ping`. The client renders a live stage trail with per-stage detail and elapsed time, so a slow provider is visible instead of an opaque skeleton.
- Composer: Enter sends, Shift+Enter adds a line, `/` focuses the composer, the textarea auto-grows, the question is capped at 1,000 characters, and **Stop** aborts the request with `AbortController`.
- Answers: grounded / refusal / clarification badges, per-answer elapsed time and cache indicator, copy answer, copy citation, ask again, contextual follow-up chips, and a collapsible “How this answer was built” trace. Sections fade in one after another.
- Sidebar: conversation titles from the first question, relative timestamps, two-step delete, clear all, and export the transcript as Markdown. Chats are saved to the signed-in account (`conversations` / `conversation_turns`) and mirrored in `localStorage` for instant rendering/offline fallback; the header shows how many saved turns are in memory. Deleting a chat removes both copies.
- Behaviour: auto-scroll only while pinned to the bottom, with a “Latest” jump button; inline stopped/error cards have retry; `aria-live` status; reduced-motion respected.
- Note: Groq does not combine structured output with token streaming, so generation itself is non-streaming. The app streams **pipeline stages** live and then reveals the validated sections; it does not fake token-by-token model output.

## Admin access

Sign in at `/login` with the seeded admin account. The credentials come from `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` in the gitignored `.env`; they are never printed here. `pnpm db:seed` upserts that email with `role = 'admin'`, so re-running it after changing `ADMIN_SEED_PASSWORD` is the password-reset path.

Admins see an **Admin** button in the top-right menu, an **Admin dashboard** shortcut in the chat sidebar, and can open `/admin/dashboard` and `/admin/upload`. `requireAdmin()` redirects non-admins to `/chat`; `/api/admin/*` returns 403.

## AI models (change via env vars, never hard-coded)

| Role | Model | Env var |
|---|---|---|
| Answer generation (primary) | `openai/gpt-oss-120b` (strict structured outputs) | `CHAT_MODEL_PRIMARY` |
| Answer generation (Groq fallback) | `openai/gpt-oss-20b` | `CHAT_MODEL_FALLBACKS` |
| Answer generation (cross-provider fallback) | `gemini-3.5-flash-lite` (JSON mode + schema) | `GEMINI_CHAT_MODEL` |
| Answer generation (last resort) | OpenRouter `:free` model | `OPENROUTER_CHAT_MODEL` |
| Classification (keyword-first) | `openai/gpt-oss-20b` | `CLASSIFIER_MODEL` |
| Embeddings (free tier) | `gemini-embedding-001`, 768-dim output | `EMBEDDING_MODEL`, `EMBEDDING_DIM` |

Notes:
- Groq's free plan for `gpt-oss-120b` is roughly **30 req/min, 1K req/day, 8K tokens/min**. The **8K tokens/min** cap is the binding constraint. The client reads `retry-after` and `x-ratelimit-reset-*`, retries once inline only for short waits (`GROQ_MAX_RETRY_WAIT_MS`), then falls through the chain.
- `llama-3.1-8b-instant` and `llama-3.3-70b-versatile` were withdrawn from Groq's catalog in Oct 2026 — the fallback chain is gpt-oss only.
- gpt-oss models are reasoning-style: generation uses `max_completion_tokens=1200` and `reasoning_effort=low`. If a Groq model rejects `reasoning_effort`, set `CHAT_REASONING_EFFORT=` empty to omit it.
- Gemini 3.5 Flash Lite uses `GEMINI_MAX_OUTPUT_TOKENS=2048` and `GEMINI_THINKING_LEVEL=LOW`; thinking tokens share the output budget, and a 1200 cap truncated some JSON answers during testing.
- The OpenRouter free model ID is a starting point and should be rechecked; missing key/model is skipped automatically.
- Groq **strict** `json_schema` mode requires every property in `required` — `confidence_note` is required-but-free-form for this reason.
- Embedding swaps require re-ingesting the whole corpus and bumping `EMBEDDING_DIM` + the `vector(768)` column.

## Law corpus coverage (Blueprint §14 — grown deliberately, verified by hand)

- Constitution of Kenya 2010 — Bill of Rights subset: Art. 24, 28, 29, 31, 37, 39, 49, 50, 51
- National Police Service Act 2011 — s. 57–61, 87, Fifth Schedule (arrest rules), Sixth Schedule (use-of-force rules)
- Traffic Act (Cap. 403) — s. 36, 73, 103A, 103B
- IPOA Act 2011 — s. 6, 25 + complaints channels

Kenya Law forbids automated scraping, so the corpus is hand-built (`corpus/*.md` with front-matter metadata). Each file carries `last_verified`; re-verify against kenyalaw.org before relying on any provision in a real situation, and re-ingest with `pnpm ingest` after edits.

## PDF → draft markdown (Phase 1)

The four full source PDFs are in `corpus-pdf/` (gitignored) and confirmed as:

| PDF | Act |
|---|---|
| `The_Constitution_of_Kenya_2010.pdf` | Constitution of Kenya, 2010 |
| `NPS Act Revised 2014.pdf` | National Police Service Act, 2011 (Cap. 84) |
| `Traffic Act CAP 403.pdf` | Traffic Act (Cap. 403) |
| `Criminal procedure act.pdf` | Criminal Procedure Code Act (Cap. 75) |

`corpus-pdf/manifest.json` holds the title/source type/URL/tags for each file.

```bash
pnpm pdf:convert                                   # all PDFs → corpus/drafts/
pnpm pdf:convert --file="Traffic Act CAP 403.pdf"  # one file
pnpm pdf:convert --dry-run                         # report only
pnpm pdf:convert --force                           # overwrite drafts
```

The converter (`scripts/pdf-to-md.ts`) uses `unpdf` locally, strips repeated headers/footers and page numbers, fixes common OCR artefacts, curly quotes and line-end hyphenation, detects Article/Section/Part/Chapter/Schedule headings, recovers titles from the table of contents, and writes one `####` heading per provision. It prints a per-file report: provision count, longest/shortest provision, possible numbering gaps, duplicate headings and suspicious text.

**It is a draft generator, not an ingestion path.** Output goes to `corpus/drafts/` (gitignored — regenerate with `pnpm pdf:convert`); the ingest CLI only reads top-level `corpus/*.md`, so a draft cannot reach the live chat UI. Review the draft, correct OCR/heading issues, fill `last_verified`, then move the file into `corpus/` and run `pnpm ingest`.

Current output: **979 draft provisions** across the four PDFs. Spot-checked drafts read correctly for Constitution Art. 49, NPS ss. 58–61, Traffic s. 36 and CPC s. 29. The report currently flags empty Part/Chapter headings (the chunker filters them), possible numbering gaps (many are explicitly repealed sections), and large schedules (the CPC First Schedule and Constitution Second Schedule), which the chunker splits at sub-clause boundaries.

Phase 1 also added `law_sources.corpus_version`, `law_chunks.content_hash` (SHA-256), a unique `(source_id, section_reference)` index, per-chunk topic tags (`lib/tagging.ts`), and a `db/migrations/` runner tracked by `schema_migrations`. Phase 2 made admin uploads require `last_verified_date`, accept document-level tags, and replace an existing title atomically after embedding succeeds.

## Eval harness

`eval/questions.json` has **30 questions**: 24 in-scope (traffic stop, arrest, search, protest, detention, IPOA complaint, plus Sheng/Swahili-mix variants) and 6 out-of-scope that must be refused (contract review, divorce, UK law, KRA tax, employment, murder penalty).

```bash
pnpm eval --retrieval-only      # retrieval + grounding, no generation
pnpm eval                       # full pipeline (needs a valid GROQ_API_KEY)
pnpm eval --limit=5             # smoke test
pnpm eval --delay-ms=5000       # pace for the free-tier token budget
```

Metrics: retrieval hit@K, refusal correctness, citation validity, average latency, tokens per request. Raw runs go to `eval/results/` (gitignored); the summary below is the record.

### Baseline — 2026-11-28 (retrieval-only)

| Metric | Before Phase 1 | After Phase 1 | After Phase 2 | After Phase 3 |
|---|---|---|---|---|
| Pass rate | **90%** (27/30) | **90%** (27/30) | **90%** (27/30) | **96.7%** (29/30) |
| In-scope pass | **100%** (24/24) | **100%** (24/24) | **100%** (24/24) | **95.8%** (23/24) |
| Retrieval hit@K | **100%** (24/24, K=6) | **100%** (24/24, K=6) | **100%** (24/24, K=6) | **95.8%** (23/24, K=4) |
| Refusal correctness | **90%** (27/30) | **90%** (27/30) | **90%** (27/30) | **96.7%** (29/30) |
| Out-of-scope refusals | **50%** (3/6) | **50%** (3/6) | **50%** (3/6) | **100%** (6/6) |
| Citation validity | n/a — generation not run | n/a | n/a | n/a |
| Average latency | **988 ms** | **1,190 ms** | **1,067 ms** | **1,176 ms** |
| Tokens per request | n/a — generation not run | n/a | n/a | n/a |
| Corpus | 4 sources / 24 chunks | 4 / 24 | 4 / 24 | 4 / 24 |
| Config | top-6, floor 0.58 | same | same | hybrid, final 4, floor 0.625 |

Phases 1–2 did not change the retrieval corpus, so their metrics are intentionally unchanged. Phase 3 changed retrieval itself: hybrid vector + full-text + citation shortcut, RRF, diversity, and a best-of grounding floor. That moved out-of-scope refusals from **50% → 100%** and overall pass rate from **90% → 96.7%**, at the cost of one borderline in-scope traffic question (top similarity 0.616) being refused rather than risking a confident wrong answer. The reranker was inactive in this run because no Jina/Cohere key is configured; the metrics measure hybrid + RRF + the 0.625 vector floor. A reranker should recover the 0.616 traffic question.

### Full pipeline — 2026-11-28 (Phase 8 final)

| Metric | Result |
|---|---|
| Pass rate | **96.7%** (29/30) |
| In-scope pass | **95.8%** (23/24) |
| Retrieval hit@4 | **95.8%** (23/24) |
| Refusal correctness | **96.7%** (29/30) |
| Out-of-scope refusals | **100%** (6/6) |
| Citation validity | **100%** (mechanical verifier; 23 generated answers, no drops/repairs) |
| Average latency | **2,903 ms** |
| Tokens per request | **930.5** (average across all 30; refusals use 0) |
| Generation provider | **Gemini 3.5 Flash Lite** (Groq key expired; Gemini was next in the chain) |
| Corpus | 4 sources / 24 chunks |
| Config | hybrid, final 4, floor 0.625, citation support 0.15, cache disabled in eval, Gemini 2048 / thinking LOW |

The full run used the live classifier, but with Groq unavailable non-keyword questions fell back to `general_rights`; keyword coverage handled the common English/Sheng/Swahili scenarios. The only failure is the same deliberate floor tradeoff: “What are my rights during a traffic stop?” at 0.616 is refused. The mechanical verifier checked every claim and source; it found no unsupported citations, so no repair call was needed. Phase 4 measured 926.1 tokens / 3,517 ms; Phase 5 932.2 / 3,113 ms; the final Phase 8 run measured 930.5 / 2,903 ms. The first full run had four generation failures from Gemini truncating JSON at 1200 output tokens; raising the Gemini cap to 2048 and setting `thinkingLevel=LOW` fixed them.

The eval calls the pipeline directly, so it bypasses HTTP rate limits and disables the answer cache (`useCache:false`); rate-limit and cache behavior is verified separately with Postgres probes.

**Full Groq path is still unmeasured** because the configured Groq key is expired; the cross-provider chain is what made the full eval possible.

Phase 2 also verified idempotency by running `pnpm ingest` twice: the database stayed at **4 sources / 24 chunks**, and a deliberately failed replacement (duplicate headings) left the previous source, date and text untouched.

**What the 0.625 floor changed:**

| Question | Top similarity | Phase 2 | Phase 3 |
|---|---|---|---|
| "What is the divorce process in Kenya?" | 0.601 — Constitution Art. 39 | falsely accepted | **refused** |
| "What are my rights if police stop me in London?" | 0.621 — NPS Sixth Schedule | falsely accepted | **refused** |
| "What is the penalty for murder in Kenya?" | 0.622 — Constitution Art. 39 | falsely accepted | **refused** |
| "What are my rights during a traffic stop?" | 0.616 — NPS s. 57 / Traffic s. 36 | accepted | **refused (cost of the floor)** |

The last row is the deliberate tradeoff: 0.616 sits below the false accepts, so a vector-only gate cannot separate it safely. A working reranker (or the Phase 4 classifier/clarification path) should recover it. This is why the Phase 3 in-scope pass is 95.8% rather than 100%, while out-of-scope refusal is now 100%.

**Generation path:** the full Phase 5 eval generated through **Gemini 3.5 Flash Lite** because Groq returned `401`; mechanical citation validity was 100% and tokens/request 932. The Groq generation path and OpenRouter fallback remain unmeasured until those keys are valid. Retrieval-only mode uses the golden-set category labels to isolate retrieval; full mode uses the live classifier.

**Interpretation:** hybrid retrieval + RRF + the 0.625 best-of floor fixed the main safety failure on this seed corpus. Phase 4 added the clarification path and a working cross-provider generation fallback. Phase 5 now mechanically withholds or drops citations that were not retrieved. Remaining work: enable the reranker (Jina key) to recover borderline in-scope questions, recalibrate on the full corpus, and Phases 6–8 (memory, Postgres limits/cache, deploy readiness).

### Unit tests

`pnpm test` — 78 passing: chunker (front matter, provision splitting, hard cap, part labels), citation matching (sub-clause normalization, fabricated citations, cross-statute collisions, substring traps), tagging (topic inference, arrest-vs-search disambiguation, tag normalization/merge), retry helpers (Retry-After HTTP-date/seconds, Google `retryDelay`, capped backoff), RRF/citation hints/diversity, reranker provider/fallback, generation-chain order/JSON parsing, the unclear/ambiguity path, citation verification (fabricated/partial/valid answers, weak support, repair note, validity math), stateless history validation/rewrite fallback, Postgres rate-limit timing helpers, and cache key normalization/versioning.

## Known limitations

- The 0.625 vector floor is conservative: it refuses one borderline in-scope traffic question (0.616) rather than risk the 0.601–0.622 false accepts. A reranker should recover it.
- The reranker is inactive until `JINA_API_KEY` or `COHERE_API_KEY` is configured; the recorded baseline is hybrid + RRF only, and `MIN_RERANK_SCORE=0.30` is provisional.
- Citation verification matches source family + base provision, not the exact sub-clause: `Article 49(1)(b)` is accepted when the retrieved `Article 49` chunk exists. It does not verify that sub-clause (b) is real.
- The lexical support check is a crude stopword/suffix-stem overlap, not semantic entailment. Weak support is flagged in `confidence_note`, not dropped.
- The one repair retry is implemented but was not triggered by the eval set because Gemini cited retrieved sources exactly; it is unit-tested at the verifier level, not end-to-end with a fabricated model answer.
- Citation validity is 100% on the 24-chunk seed eval; the full corpus and a weaker model may expose more citation errors.
- The citation shortcut recognizes `Article N`, `Section N` and `Cap N`; it does not yet parse every citation format or abbreviations beyond the mapped source hints.
- Per-chunk tags are working, but the full corpus is not ingested yet and the tag map/boost still needs recalibration after review.
- The 979 PDF draft provisions await manual review; `corpus/drafts/` is deliberately excluded from ingestion.
- Draft reports flag empty Part/Chapter headings (the chunker filters them), possible numbering gaps (many are repealed sections) and very large schedules (the chunker splits them).
- Admin upload is single-document only; bulk loading is CLI-only by design.
- Gemini retries are bounded; a long advertised wait aborts the ingest safely (the old document is untouched) rather than hanging the CLI.
- Rate limiting is Postgres-backed, but fails open if the rate-limit database query itself fails. The Groq token budget is a pre-flight estimate (`GROQ_ESTIMATED_TOKENS_PER_REQUEST`), not actual token accounting.
- The answer cache only serves standalone questions (no history), has a 24h TTL and is keyed by corpus version; the first request for a scenario still pays full retrieval/generation cost.
- Chat transcripts are saved to the signed-in account (`conversations` / `conversation_turns`) so they survive refresh/new device and can be referenced by later turns; the client also keeps a localStorage mirror. Delete a conversation or “Clear all chats” to remove them. The 10-turn memory limit is configurable via `MEMORY_MAX_TURNS`. The follow-up rewrite uses the cross-provider chain (Groq → Gemini → OpenRouter), so it keeps working when Groq is unavailable.
- `/api/ask` is capped at 60s and observes ~2.9–3.5s in the eval; `/api/admin/upload` is capped at 120s and may need a Pro/Fluid plan for very large single documents. Bulk loading remains CLI-only.
- The full evaluation generated through Gemini 3.5 Flash Lite because Groq returned `401`. The Groq generation path and OpenRouter fallback remain unexercised until those keys are valid.
- Gemini free-tier rate limits apply; the full eval was paced at 3 seconds between questions.
- The classifier still uses Groq only. With the current key expired, non-keyword questions fall back to `general_rights`; the **follow-up rewrite now uses the cross-provider chain** (verified with Gemini: “What about at night?” became a grounded traffic-stop question using saved memory). The keyword lexicon covers the common English/Sheng/Swahili scenarios, but the Groq classifier path is unmeasured until the key is replaced.
- The Next.js 16.4.6 security upgrade is committed in the `security/next-16.4.6` worktree but is not merged into this checkout.

## Changelog

- **2026-11-30** — **Phase 9.1:** full-width chat + account-saved memory. The transcript, answer cards, composer and empty state now use the full main column instead of `max-w-3xl`; the sidebar's horizontal scrollbar is gone. Added `conversations` + `conversation_turns` (`006_conversations.sql`) and `lib/conversations.ts` / `/api/conversations` for account-scoped saved chats (create, list, detail, append turn, delete one, clear all). `/api/ask` now accepts `conversationId` and loads up to `MEMORY_MAX_TURNS=10` prior successful `{question, situation_summary}` turns as memory; the client sends its local 3-turn history only until the first turn is synced. The client mirrors chats in `localStorage`, restores account chats on a new browser, backfills unsynced local turns with idempotent `clientTurnId`s, and shows “N saved turns in memory” in the header. Sidebar delete is a two-step confirm and clears the server copy. Privacy copy updated: chats are now saved to the account and deleteable; `question_logs`/`generation_logs` remain text-free. Migration applied; CRUD, JSONB, history loading and a live `/api/ask` with `conversationId` verified. The follow-up rewrite now uses the cross-provider chain (Groq → Gemini → OpenRouter) instead of Groq-only, so memory follow-ups work with the current expired Groq key; “What about at night?” against a saved traffic-stop chat returned a grounded traffic answer. Typecheck, lint and 78 tests pass.
- **2026-11-30** — **Phase 9:** conversational chat UI + live progress. `/api/ask` now opens the NDJSON stream **before** the pipeline runs and emits `stage` events (`cache → understand → search → ground → write → verify`) plus 8s pings, so the browser shows what is happening and how long it has taken instead of an opaque skeleton. New chat workspace: local conversation sidebar (desktop) / drawer (mobile), ChatGPT-style user/assistant messages, live stage trail with per-stage detail and timings, section-by-section answer animation, grounded/refusal/clarification badges, copy answer, copy citation, ask-again, contextual follow-ups, collapsible “how this answer was built”, elapsed/cache indicator, Stop via `AbortController`, inline error/stopped cards with retry, auto-scroll with a “Latest” jump button, auto-growing composer (Enter send / Shift+Enter newline / `/` focus), export transcript to Markdown, delete with undo, and clear-all. *(The “local-only history / no server conversation text” part of this entry is superseded by Phase 9.1.)* Verified the stream end-to-end against the live pipeline (stages arrived progressively; answer + `done` event followed) and `/chat`, `/admin/dashboard`, `/admin/upload` render for the seeded admin. Typecheck, lint and the 78 tests pass.
- **2026-11-28** — **Phase 8:** deploy readiness. Added `[ask] timing` stage logs (rewrite/classify/retrieve/generate/total, provider/model, no text), documented `maxDuration` (60s ask, 120s admin upload) and Vercel plan implications, confirmed migrations/seed/env deploy steps, and added `Roadmap.md`. Final eval: **96.7% overall, 95.8% in-scope, 100% out-of-scope refusal, 100% citation validity, 930.5 tokens/request, 2,903 ms**; 78 tests pass.
- **2026-11-28** — **Phase 7:** Postgres rate limits + answer cache. Replaced the in-memory limiter with `rate_limits` atomic counters for user/IP and shared Groq request/token + Gemini request budgets; 429 now carries `Retry-After`. Added `answer_cache` for standalone questions keyed by normalized question + `corpus_version`, TTL 24h, verified-success only, cache hits still log the category. Cache/rate-limit probes verified a 429 and a zero-generation cache hit.
- **2026-11-28** — **Phase 6:** stateless conversation memory. The client sends up to 3 prior `{question, situation_summary}` turns (500-char caps); a cheap classifier-model rewrite turns follow-ups into standalone retrieval questions; the final prompt includes the short summaries; nothing is persisted server-side. Added “New conversation” reset. 78 tests pass after the memory/limit/cache suites.
- **2026-11-28** — **Phase 5:** mechanical citation verification. Added `lib/verify-answer.ts`, which runs after Zod and before streaming: every right/power claim and every `sources` entry is matched against the final grounded chunks; unretrieved citations are dropped, the source list is rebuilt, and if every claim is dropped (or no source survives) the pipeline withholds the answer with `CITATION_FAILED_ANSWER` / `done: citation_failed`. A single repair regeneration is attempted when unsupported citations exist (`CITATION_REPAIR_ENABLED`), keeping the better original/repair. Added a stopword/suffix-stem lexical support check (`CITATION_SUPPORT_MIN_OVERLAP=0.15`); weak support is flagged in `confidence_note`, not dropped. Diagnostics/eval now report `totalCitations`, `validCitations`, drops, weak claims and repair status. Full eval: **96.7% overall, 95.8% in-scope, 100% out-of-scope refusal, 100% mechanical citation validity, 932 tokens/request, 3,113 ms**; no drops or repair calls on this set. 66 tests pass.
- **2026-11-28** — **Phase 4:** cross-provider generation + real `unclear` path. Added `lib/generate.ts` (Groq strict JSON → Gemini 3.5 Flash Lite JSON mode → OpenRouter `:free`), with provider-aware retry/timeout/429 handling and fallback. Reduced the Groq budget to 1200 tokens with `reasoning_effort=low`; Gemini uses 2048 output tokens and `thinkingLevel=LOW` to stop JSON truncation. Added `generation_logs` (`003_generation_logs.sql`) with provider/model/status/tokens/latency only, plus a dashboard section. The classifier enum now includes `unclear`, and `general_rights` questions near the floor/near-ties return one clarifying question with zero generation calls. Full eval (Gemini fallback because the Groq key is expired): **96.7% overall, 95.8% in-scope, 100% out-of-scope refusal, 100% citation validity, 926 tokens/request, 3,517 ms**. 55 tests pass.
- **2026-11-28** — **Phase 3:** hybrid retrieval. Added a generated `search_vector` (weighted section reference + body) with a GIN index (`db/migrations/002_hybrid_search.sql`). Retrieval now merges vector top-15, full-text top-15 and an explicit-citation shortcut (`Article N`, `Section N`, `Cap N`) with Reciprocal Rank Fusion (k=60), reranks up to 12 candidates through a provider-agnostic `lib/rerank.ts` (`jina` default, `cohere`, `llm`, `none`), applies a best-of grounding floor (`MIN_SIMILARITY=0.625` or `MIN_RERANK_SCORE=0.30`) **before** the final slice, caps `(part n/m)` siblings per provision, and takes final K=4. Reranker errors/missing keys fall back to RRF with a throttled warning. Eval: **90% → 96.7%** overall, **50% → 100%** out-of-scope refusals, 95.8% in-scope (one borderline traffic question refused by the conservative floor), 1,176 ms average. The baseline ran without a Jina/Cohere key, so it measures hybrid + RRF, not reranking. 41 tests pass.
- **2026-11-28** — **Phase 2:** ingestion is now safe and idempotent. `ingestDocument` chunks/embeds first, then in one transaction deletes any source with the same title (cascade) and bulk-inserts all chunks via `jsonb_to_recordset` — a failed embed or transaction leaves the old document untouched. CLI and admin upload share the path; admin upload now requires `last_verified_date`, accepts tags, and the UI reports Replaced vs Added truthfully. Gemini embeddings retry 429/5xx using `Retry-After`/`retryDelay` with capped exponential backoff (`EMBEDDING_MAX_RETRIES`, `EMBEDDING_RETRY_BASE_MS`, `EMBEDDING_MAX_RETRY_WAIT_MS`). Verified two consecutive ingests stay at 4 sources / 24 chunks, and a deliberately failed replacement preserves the previous source. Eval unchanged at 90% / 100% hit@6 / 50% out-of-scope refusal; 28 tests pass.
- **2026-11-28** — **Phase 1:** confirmed the four source PDFs (Constitution 2010, NPS Act Cap. 84, Traffic Act Cap. 403, Criminal Procedure Code Cap. 75) and added `scripts/pdf-to-md.ts` + `corpus-pdf/manifest.json`; generated **979 draft provisions** in `corpus/drafts/` (review-only, excluded from ingestion). Added `db/migrations/001_corpus_metadata.sql` + migration runner, `law_sources.corpus_version`, `law_chunks.content_hash`, a unique `(source_id, section_reference)` index, per-chunk keyword tagging (`lib/tagging.ts`), and a tags field on admin upload. Re-ingested the 24-chunk seed corpus. Eval unchanged at 90% overall / 100% hit@6 / 50% out-of-scope refusal (drafts not ingested); 23 tests pass. Next.js 16.4.6 security upgrade committed in the separate `security/next-16.4.6` worktree.
- **2026-11-28** — **Phase 0:** added `scripts/eval.ts` + 30-question `eval/questions.json`; extracted the request flow into `lib/ask-pipeline.ts` with diagnostics; added `lib/citations.ts` + 15 unit tests; Groq client now reports usage, honors `retry-after`/`x-ratelimit-reset-*`, and retries a 429 once only for short waits. Retrieval-only baseline: 90% overall, 100% hit@6, 100% in-scope, 50% out-of-scope refusal. Full baseline blocked by expired `GROQ_API_KEY`. README gained architecture, data-model and pipeline diagrams; `.env.example` removed stale llama models and unused vars; Blueprint corrected (768-dim, chunk wording, plaintext password removed).
- **2026-10-23** — Dev-leftover cleanup: removed `scripts/chunk-check.ts` + stray output file, dropped the unused `invite_codes` table from the schema and the live DB, and tightened the `source_type` CHECK constraint (removed the leftover `'test'` value). Blueprint §6.2/README updated; app re-verified.
- **2026-10-23** — End-to-end verified: grounded ask with citations, no-grounding refusal (threshold calibrated to 0.58), 401/403 guards, admin upload/sources/delete, dashboard. Removed invite-code requirement per owner decision (normal signup; Blueprint §5 updated to match). Model chain updated after Groq withdrew the llama models — classifier/fallback now `openai/gpt-oss-20b`; blueprint security notes updated. Migration/seed/ingest all pass; lint, typecheck and build clean (15 routes).
- **2026-10-23** — Built `/api/ask` full 10-step pipeline + streaming NDJSON renderer, chat UI, admin dashboard/upload, rate limiter; ingested 24-chunk seed corpus (Gemini embeddings); README/Blueprint converted from OpenRouter to Groq per owner decision.
- **2026-10-23** — Schema + pgvector migration live on Neon; admin seeded; auth (signup/login/logout/me + DB sessions + `proxy.ts`) built; Groq/Gemini model layer, law chunker, ingestion CLI built.
- **2026-10-23** — Provider decision: Groq replaces OpenRouter for chat/classification (Groq has no embeddings API); Gemini embeddings (free tier, 768-dim) chosen for vector search.
- **2026-10-23** — Added `.env.example`; README rewritten from template boilerplate.
- **2026-10-23** — Scaffolded from Next.js 16 + shadcn (radix-maia) template.
