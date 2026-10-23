-- Sheria Bot schema (Blueprint Section 6.2)
-- Applied idempotently by `pnpm db:migrate`.

CREATE EXTENSION IF NOT EXISTS vector;

-- ── Users & auth ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);

-- ── Law corpus ────────────────────────────────────────────────────────
-- (The `invite_codes` table from the original draft was dropped — signup is
-- a plain email + password flow.)

CREATE TABLE IF NOT EXISTS law_sources (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title              TEXT NOT NULL,
  source_type        TEXT NOT NULL
                     CHECK (source_type IN ('constitution', 'act', 'standing_order', 'other')),
  official_url       TEXT,
  last_verified_date DATE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS law_sources_type_idx ON law_sources(source_type);

-- 768-dim embeddings (Gemini gemini-embedding-001, output_dimensionality=768).
-- If the embedding model is ever swapped, all vectors must be regenerated.
CREATE TABLE IF NOT EXISTS law_chunks (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id         UUID NOT NULL REFERENCES law_sources(id) ON DELETE CASCADE,
  section_reference TEXT NOT NULL,
  chunk_text        TEXT NOT NULL,
  embedding         vector(768) NOT NULL,
  topic_tags        TEXT[] NOT NULL DEFAULT '{}',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- HNSW works fine with small corpora and doesn't need pre-counting rows.
CREATE INDEX IF NOT EXISTS law_chunks_embedding_hnsw
  ON law_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS law_chunks_tags_idx ON law_chunks USING gin (topic_tags);
CREATE INDEX IF NOT EXISTS law_chunks_source_idx ON law_chunks(source_id);

-- ── Usage dashboard (deliberately no question text — Blueprint 6.2) ───
CREATE TABLE IF NOT EXISTS question_logs (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID REFERENCES users(id) ON DELETE CASCADE,
  category   TEXT NOT NULL
             CHECK (category IN ('traffic_stop','arrest','search','protest',
                                 'detention','general_rights','unclear')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS question_logs_created_idx ON question_logs(created_at);
CREATE INDEX IF NOT EXISTS question_logs_user_idx ON question_logs(user_id);
