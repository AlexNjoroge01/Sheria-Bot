# Sheria Bot — Roadmap, Phase Documentation & Next Steps

**Status:** Phases 0–8 implemented (2026-11-28). No test run started yet.
**Purpose of this file:** explain what was built in every phase, how the pieces fit together, where the code lives, and what to do next.

**Documentation map**

| File | What it is for |
|---|---|
| `README.md` | Setup, architecture diagrams, env vars, feature status, eval baseline, changelog |
| `Blueprint.md` | Original product/engineering spec and the as-built status |
| `Roadmap.md` (this file) | Phase-by-phase explanation, testing checklist, next steps |
| `Design.md` | Visual system (warm cream/terracotta editorial aesthetic) |
| `eval/questions.json` | The 30-question golden set |
| `corpus-pdf/` | Source PDFs + manifest (reviewed manually; no scraping) |

---

## 1. System at a glance

Sheria Bot lets a Kenyan ask a plain-language legal question and get a structured answer grounded in retrieved Kenyan law, with citations. It is **legal information, not legal advice**.

### End-to-end request flow

```
Browser chat
  → POST /api/ask { question, history ≤ 3 }
  → session check (401 before any quota)
  → Zod validation
  → Postgres rate limits (user/IP/shared provider budgets)
  → answer cache (standalone questions only)
  → follow-up rewrite (only when history exists)
  → classify (keywords → gpt-oss-20b → unclear)
  → embed query (Gemini, RETRIEVAL_QUERY)
  → hybrid retrieval
       vector top-15 + full-text top-15 + explicit-citation shortcut
       → Reciprocal Rank Fusion (k=60) → 12 candidates
       → optional reranker (Jina/Cohere/LLM/none)
       → best-of grounding floor (vector 0.625 / rerank 0.30)
       → per-provision diversity → final 4
  → question_logs (category only; after retrieval)
  → unclear or ambiguous general-rights? one clarifying question, no generation
  → no survivors? structured refusal, no generation
  → generate via Groq → Gemini → OpenRouter
  → Zod validation (one repair retry)
  → mechanical citation verification (drop/repair; withhold if nothing survives)
  → generation_logs (provider/model/tokens/latency only)
  → NDJSON sections to client
```

### Component map

| Layer | Files | What it does |
|---|---|---|
| Auth | `lib/auth.ts`, `app/api/auth/*`, `proxy.ts` | bcrypt credentials, DB sessions, httpOnly cookie, 401/403 guards |
| Ask route | `app/api/ask/route.ts` | auth → Zod → Postgres limits → pipeline → NDJSON |
| Pipeline | `lib/ask-pipeline.ts` | cache → rewrite → classify → retrieve → ground/clarify → generate → verify → log |
| Memory | `lib/rewrite.ts` | turns a follow-up into a standalone retrieval question |
| Classification | `lib/classify.ts` | keyword lexicon + cheap model fallback + `unclear` |
| Retrieval | `lib/retrieval.ts` | hybrid vector + FTS + citation shortcut, RRF, floor, diversity |
| Reranker | `lib/rerank.ts` | Jina/Cohere/LLM/none; RRF fallback |
| Embeddings | `lib/embedding.ts` | Gemini `batchEmbedContents` (documents + queries) |
| Generation | `lib/generate.ts`, `lib/groq.ts` | cross-provider chain, JSON modes, retries |
| Answer contract | `lib/answer-schema.ts` | Zod schema + safe refusal/failure/clarification answers |
| Citation verifier | `lib/citations.ts`, `lib/verify-answer.ts` | normalization, matching, dropping, lexical support |
| Rate limits | `lib/rate-limiter.ts`, `rate_limits` | Postgres counters + shared provider budgets |
| Cache | `lib/answer-cache.ts`, `answer_cache` | standalone verified answers keyed by question + corpus version |
| Indexing | `lib/chunker.ts`, `lib/ingest.ts` | provision chunking, tags, embed, replace-by-title insert |
| PDF drafts | `scripts/pdf-to-md.ts`, `corpus-pdf/manifest.json` | PDF → reviewed markdown draft + report |
| Eval | `scripts/eval.ts`, `eval/questions.json` | hit@K, refusal, citation, latency, tokens |
| Admin | `app/admin/*`, `app/api/admin/*` | upload, source list/delete, usage dashboard |

### Data model

| Table | Purpose | Privacy note |
|---|---|---|
| `users` | account, bcrypt hash, role | — |
| `sessions` | token hash, expiry | — |
| `law_sources` | title, type, URL, `last_verified_date`, `corpus_version` | public law only |
| `law_chunks` | text, `vector(768)`, tags, `content_hash`, generated `search_vector` | public law only |
| `question_logs` | user, category, timestamp | **category only** |
| `generation_logs` | provider, model, status, tokens, latency | **no text** |
| `rate_limits` | key, window, count | counters only |
| `answer_cache` | question-hash key, answer JSON, category, corpus version, expiry | standalone answers only |
| `schema_migrations` | applied migration names | — |

### Key RAG concepts in this codebase

- **Chunk** — one coherent legal provision, not an arbitrary token slice. The chunker uses headings and sub-clauses.
- **Embedding** — Gemini 768-d vector; document chunks use `RETRIEVAL_DOCUMENT`, live questions use `RETRIEVAL_QUERY`.
- **Vector search** — pgvector cosine similarity (`<=>`).
- **Full-text search** — Postgres `tsvector`/GIN over section reference + body.
- **RRF** — Reciprocal Rank Fusion merges ranked lists without comparing raw scores.
- **Reranker** — cross-encoder that reorders the fused candidates; optional because of provider keys/limits.
- **Grounding floor** — a confidence gate. No survivor → refuse instead of letting the model answer from general knowledge.
- **Citation verification** — mechanical check that every cited provision was actually retrieved; unsupported claims are dropped.
- **Clarification** — when the category is unclear or a general-rights question is ambiguous, ask one question instead of guessing.

---

## 2. Phase-by-phase documentation

### Phase 0 — Eval harness and pipeline extraction

**Goal:** make retrieval/generation measurable before changing it.

**Built**
- `eval/questions.json`: 30 questions (24 in-scope, 6 out-of-scope), including Sheng/Swahili variants.
- `scripts/eval.ts`: full and retrieval-only modes; hit@K, refusal correctness, citation validity, latency, tokens/request.
- `lib/ask-pipeline.ts`: extracted the request flow from the route so the eval can call it with diagnostics.
- `lib/citations.ts`: normalization, source-family/provision matching.
- Groq client: usage reporting, `Retry-After`/`x-ratelimit-reset-*` handling, one short-wait retry.

**How it works**
- `pnpm eval --retrieval-only` bypasses generation and uses the golden-set category label to isolate retrieval.
- `pnpm eval` runs the live pipeline (classifier, retrieval, generation, verification).
- Raw results go to `eval/results/`; the README records the summary.

**Baseline:** 90% overall, 100% hit@6, 50% out-of-scope refusal. This exposed the core safety problem: a single cosine floor accepts out-of-scope questions that share vocabulary.

---

### Phase 1 — PDF → reviewed markdown, corpus metadata, per-chunk tags

**Goal:** get the real full-law PDFs into a reviewable pipeline without scraping, and stop treating a whole document as one topic.

**Built**
- `scripts/pdf-to-md.ts` + `pnpm pdf:convert`:
  - local `unpdf` text extraction
  - strips repeated headers/footers/page numbers
  - fixes curly quotes, ligatures, OCR artefacts, line-end hyphenation
  - detects Article/Section/Part/Chapter/Schedule headings
  - recovers title text from the table of contents
  - writes drafts to `corpus/drafts/` (gitignored) + `_report.json`
- Confirmed four PDFs: Constitution 2010, NPS Act Cap. 84, Traffic Act Cap. 403, CPC Cap. 75.
- 979 draft provisions generated; **not ingested** until reviewed.
- `db/migrations/001_corpus_metadata.sql`:
  - `law_sources.corpus_version`
  - `law_chunks.content_hash` (SHA-256)
  - unique `(source_id, section_reference)`
  - migration runner + `schema_migrations`
- `lib/tagging.ts`: per-chunk keyword inference (`arrest`, `search`, `traffic_stop`, `protest`, `detention`, `complaint`, `general_rights`), merged with document tags.
- Admin upload accepts document-level tags.

**How it works**
- Drafts are excluded from `pnpm ingest` because the CLI only reads top-level `corpus/*.md`.
- A human reviews a draft, fills `last_verified`, moves it into `corpus/`, then ingests.
- The unique index catches duplicate headings; `ingestDocument` throws a clear error before embedding.

**Limitations:** drafts contain empty structural headings (the chunker filters them), possible numbering gaps (many are repealed sections), and very large schedules (the chunker splits them).

---

### Phase 2 — Safe, idempotent ingestion

**Goal:** re-ingestion must never destroy a good document, and bulk inserts must not be row-by-row.

**Built**
- `lib/ingest.ts`: embed all chunks first; then in one transaction:
  1. delete any `law_sources` with the same title (chunks cascade),
  2. insert the new source,
  3. bulk-insert chunks with `jsonb_to_recordset`.
- A failed embedding/dimension check/transaction leaves the old document untouched.
- `lib/retry.ts`: Gemini 429/5xx retry with `Retry-After`/`retryDelay` and capped exponential backoff.
- Admin upload requires `last_verified_date`, accepts tags, and reports **Replaced** vs **Added**.
- CLI no longer deletes before embedding.

**Verified:** two consecutive `pnpm ingest` runs stayed at 4 sources / 24 chunks; a deliberately failed replacement preserved the previous source, date and text.

---

### Phase 3 — Hybrid retrieval + reranker

**Goal:** make retrieval find exact legal references and reject out-of-scope questions more safely.

**Built**
- `db/migrations/002_hybrid_search.sql`: generated `search_vector` (weighted section reference + body) + GIN index.
- `lib/retrieval.ts`:
  - vector top-15
  - full-text top-15 (`ts_rank_cd`)
  - explicit-citation shortcut (`Article N`, `Section N`, `Cap N`)
  - RRF k=60
  - 12 fused candidates
  - best-of grounding floor (`MIN_SIMILARITY=0.625` or `MIN_RERANK_SCORE=0.30`)
  - per-provision diversity cap, final 4
  - floor applied **before** the final slice (fixes the old “slot then filter” bug)
- `lib/rerank.ts`: Jina (default), Cohere, LLM, none; timeout/error/missing key → RRF order.
- Citation shortcut verified: “Article 49” ranks Article 49 first; “section 36 of the Traffic Act” ranks Section 36 first; “Cap 403” returns Traffic.

**Eval impact:** 90% → 96.7% overall, out-of-scope refusal 50% → 100%, one borderline in-scope traffic question (0.616) refused by the conservative floor. The reranker was inactive because no Jina/Cohere key is configured; the baseline is hybrid + RRF.

---

### Phase 4 — Cross-provider generation + real `unclear`

**Goal:** stop a single provider outage/key expiry from breaking generation, reduce token cost, and stop guessing on unclear questions.

**Built**
- `lib/generate.ts`: Groq `gpt-oss-120b` → Groq `gpt-oss-20b` → Gemini 3.5 Flash Lite → OpenRouter `:free`.
  - Groq strict `json_schema`
  - Gemini `responseMimeType: application/json` + `responseSchema`
  - OpenRouter JSON mode, with a fallback if a free model rejects `response_format`
  - 429/5xx handling, timeout, provider fallback
- Budget: `CHAT_MAX_COMPLETION_TOKENS=1200`, `CHAT_REASONING_EFFORT=low`; Gemini `GEMINI_MAX_OUTPUT_TOKENS=2048`, `GEMINI_THINKING_LEVEL=LOW`.
- `db/migrations/003_generation_logs.sql` + dashboard provider/model/token section.
- Classifier enum includes `unclear`; provider outage falls back to `general_rights`.
- Ambiguity path: unclear or ambiguous general-rights → one clarifying question, zero generation.
- Added basic Sheng/Swahili traffic/arrest/search keywords.

**Why Gemini settings matter:** the first full eval had four generation failures because Gemini truncated JSON at 1200 output tokens; 2048 + low thinking fixed it.

**Eval impact:** first full end-to-end run; 96.7% overall, 100% out-of-scope refusal, 100% citation validity (pre-verifier), 926 tokens/request, 3,517 ms.

---

### Phase 5 — Mechanical citation verification

**Goal:** never stream an answer that cites law which was not retrieved.

**Built**
- `lib/verify-answer.ts`, run after Zod and before streaming:
  - normalize citations (case, whitespace, dashes)
  - match by source family + base provision
  - drop claims whose citation is not in the final grounded chunks
  - drop unsupported `sources` entries; rebuild the list
  - all claims dropped or no source → `CITATION_FAILED_ANSWER` / `citation_failed`
  - one repair regeneration when unsupported citations exist
  - lexical support check (`CITATION_SUPPORT_MIN_OVERLAP=0.15`); weak support is flagged in `confidence_note`, not dropped
- `CITATION_FAILED_ANSWER` and the `citation_failed` done/refusal reason.
- Eval citation-validity now comes from the verifier’s raw counts, not the final (already-cleaned) answer.

**Verified:** unit tests for fabricated/partial/valid answers, weak support, power claims, validity math, repair note. Full eval: 100% citation validity, no drops/repairs on the seed set.

**Limitation:** matching is provision-level; a fabricated sub-clause inside a retrieved article would pass. The lexical check is a heuristic, not semantic entailment.

---

### Phase 6 — Stateless conversation memory

**Goal:** support follow-ups without persisting conversations.

**Built**
- `askSchema` history: max 3 turns, each `{question ≤500, situation_summary ≤500}`; **no full answers**.
- `lib/rewrite.ts`: cheap classifier-model rewrite of the follow-up into a standalone question; `REWRITE_MAX_TOKENS=200`; fails open to the original.
- Retrieval and classification use the rewritten question; generation prompt includes the short summaries.
- Client builds history from the last up to 3 completed exchanges, truncates to 500 chars, sends it.
- “New conversation” clears the client state; logout/unmount clears it too.
- Nothing is persisted server-side; `question_logs` remains category-only.

---

### Phase 7 — Postgres rate limits + answer cache

**Goal:** make cost protection work on serverless instances and avoid paying for repeated standalone questions.

**Built**
- `db/migrations/004_rate_limits.sql`: `rate_limits(key, window_start, count)` with atomic `INSERT ... ON CONFLICT ... count = count + amount`.
- `lib/rate-limiter.ts`:
  - `user:<id>:minute|day`
  - `ip:<ip>:minute|day`
  - `global:groq:requests:minute|day`
  - `global:groq:tokens:minute|day` (pre-flight estimated token reservation)
  - `global:gemini:requests:minute|day`
  - 429 + `Retry-After`; fail-open only if the counter DB fails; opportunistic cleanup.
- `db/migrations/005_answer_cache.sql` + `lib/answer-cache.ts`:
  - key = SHA-256(normalized question + `corpus_version`)
  - standalone questions only
  - verified successes only; no refusals/failures
  - 24h TTL; cache hit still writes the category-only `question_logs` row
  - corpus version change invalidates old keys

**Verified with probes:** a forced over-limit returned 429 with `Retry-After`; a repeated standalone question returned `provider: cache`, 0 generation tokens, 2 question logs, 1 generation log.

---

### Phase 8 — Deploy readiness

**Goal:** make the slow path visible and the deployment repeatable.

**Built**
- `[ask] timing` logs: rewrite/classify/retrieve/generate/total ms + provider/model, never text.
- Documented `maxDuration`: `/api/ask` 60s (observed ~2.9s avg), `/api/admin/upload` 120s (Hobby vs Pro; bulk CLI recommended).
- Migration/seed/env/password-rotation/deploy checklist.
- `Roadmap.md` (this file) and final README/Blueprint status.

**Final eval:** 96.7% overall, 95.8% in-scope, 95.8% hit@4, 96.7% refusal correctness, 100% out-of-scope refusal, 100% mechanical citation validity, 930.5 tokens/request, 2,903 ms, 78 tests.

---

## 3. Eval history

| Milestone | Pass | In-scope | Hit@K | Refusal | Out-of-scope | Citation | Latency | Tokens |
|---|---|---|---|---|---|---|---|---|
| Phase 0 retrieval-only | 90% | 100% | 100% @6 | 90% | 50% | n/a | 988 ms | n/a |
| Phase 1 retrieval-only | 90% | 100% | 100% @6 | 90% | 50% | n/a | 1,190 ms | n/a |
| Phase 2 retrieval-only | 90% | 100% | 100% @6 | 90% | 50% | n/a | 1,067 ms | n/a |
| Phase 3 retrieval-only | 96.7% | 95.8% | 95.8% @4 | 96.7% | 100% | n/a | 1,176 ms | n/a |
| Phase 4 full | 96.7% | 95.8% | 95.8% @4 | 96.7% | 100% | 100% | 3,517 ms | 926.1 |
| Phase 5 full | 96.7% | 95.8% | 95.8% @4 | 96.7% | 100% | 100% | 3,113 ms | 932.2 |
| Phase 8 final | 96.7% | 95.8% | 95.8% @4 | 96.7% | 100% | 100% | 2,903 ms | 930.5 |

The only failing question is “What are my rights during a traffic stop?” (top similarity 0.616), refused by the conservative 0.625 floor. The reranker is the intended recovery path.

---

## 4. How to run the system

```bash
pnpm install
pnpm db:migrate          # schema + migrations 001–005
pnpm db:seed             # admin from ADMIN_SEED_EMAIL/PASSWORD
pnpm pdf:convert         # optional: PDFs → corpus/drafts/ (review first)
pnpm ingest              # top-level corpus/*.md → law_sources/law_chunks
pnpm eval --retrieval-only
pnpm eval --delay-ms=3000
pnpm dev                 # http://localhost:3000
pnpm test
pnpm build
```

- Drafts in `corpus/drafts/` are **never** ingested automatically.
- The admin upload is for one document at a time; bulk loading is the CLI.
- The eval disables the answer cache (`useCache:false`) and bypasses HTTP rate limits because it calls the pipeline directly.

---

## 5. Next steps

### 5.1 Immediate testing run (when keys are ready)

1. **Replace `GROQ_API_KEY`.** The current key returns `401 expired_api_key`. This unlocks:
   - the live classifier,
   - the follow-up rewrite,
   - the Groq primary/fallback generation path.
2. **Optional `JINA_API_KEY`.** Activates the default reranker. Re-run the eval, inspect `rerankScore`, and calibrate `MIN_RERANK_SCORE`.
3. **Optional `OPENROUTER_API_KEY`.** Exercises the last-resort `:free` fallback.
4. **Run the eval** with pacing:
   ```bash
   pnpm eval --delay-ms=3000
   ```
5. **UI smoke test**
   - signup → login → logout
   - each quick-scenario question
   - follow-up (“what about at night?”) → confirm rewrite/history
   - “New conversation” → history resets
   - repeat a standalone question → cache hit
6. **Admin**
   - upload a reviewed `.md` with `last_verified`
   - re-upload the same title → “Replaced”, no duplicates
   - remove a source
   - dashboard: categories, unclear count, provider/model/tokens
   - confirm logs contain no question/answer text
7. **Rate limits**
   - exceed the per-user minute limit → 429 + `Retry-After`
   - confirm shared provider counters increment
8. **Deploy**
   - run migrations 001–005
   - set all `.env.example` values
   - confirm `maxDuration` fits the plan
   - rotate admin password via env + `pnpm db:seed`
   - check `[ask] timing` and p95 latency

### 5.2 Full corpus onboarding

- Review `corpus/drafts/` (979 proposals across Constitution, NPS, Traffic, CPC).
- Fill `last_verified`, fix OCR/headings, move reviewed files into `corpus/`.
- Run `pnpm ingest` (bulk CLI).
- Re-run the eval and recalibrate:
  - `MIN_SIMILARITY`
  - `RETRIEVAL_AMBIGUITY_MARGIN` / `RETRIEVAL_AMBIGUITY_GAP`
  - `MIN_RERANK_SCORE` once the reranker is active
- Bump `corpus_version`/`last_verified` so the answer cache invalidates.
- Update the README corpus coverage and eval table.

### 5.3 Quality and monitoring

- Expand the eval set: more Sheng/Swahili, citation-exact questions, adversarial out-of-scope, multi-turn follow-ups.
- Add a monitored eval regression threshold in CI.
- Track provider 429s, p95 latency, cache hit rate, rate-limit hits, and citation-drop rate.
- Add a small dashboard panel for cache/rate-limit/citation stats if operators need it.
- Consider a hybrid-weight/MMR tuning pass and a corpus-version admin control.

### 5.4 Security upgrade

The verified Next.js 16.4.6 upgrade is committed in the `security/next-16.4.6` worktree but is **not merged**. Before production:
- commit/stash current work,
- merge `security/next-16.4.6`,
- resolve `package.json`/`pnpm-lock.yaml` with the current `unpdf` dependency,
- `pnpm install`,
- re-run `pnpm typecheck`, `pnpm test`, `pnpm build`.

---

## 6. Known limitations (current)

- Full PDF corpus is not ingested; the eval measures the 24-chunk seed subset.
- 0.625 floor refuses one borderline in-scope traffic question; reranker key is missing.
- Reranker inactive until Jina/Cohere is configured; `MIN_RERANK_SCORE=0.30` provisional.
- Citation verification is provision-level, not sub-clause-exact; lexical support is a warning.
- Groq key expired; classifier/rewrite/Groq generation unmeasured until replaced.
- Cache is standalone-only, 24h TTL; corpus edits must bump `corpus_version`.
- Rate limits fail open on a Postgres outage; Groq token budget is a pre-flight estimate.
- Memory is client-only and resets on refresh/new chat/logout.
- Next.js 16.4.6 upgrade is in a worktree, unmerged.

---

## 7. Status summary

| Area | Status |
|---|---|
| Auth + chat + admin | ✅ complete |
| Indexing (seed subset) | ✅ complete; full corpus drafts pending review |
| Hybrid retrieval + reranker | ✅ code complete; reranker key pending |
| Cross-provider generation | ✅ code complete; Gemini path exercised, Groq key pending |
| Citation verification | ✅ complete; 100% on seed eval |
| Stateless memory | ✅ complete |
| Postgres limits + cache | ✅ complete; probes pass |
| Deploy readiness | ✅ documented; final eval recorded |
| Tests | ✅ 78 passing |
| Typecheck / lint / build | ✅ clean |
| Testing run | ⏸ not started (no test runs today) |
