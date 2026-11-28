-- Phase 3: full-text search column for hybrid retrieval.
-- Idempotent. The generated column is maintained by Postgres on insert/update.

ALTER TABLE law_chunks
  ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english'::regconfig, coalesce(section_reference, '')), 'A') ||
    setweight(to_tsvector('english'::regconfig, coalesce(chunk_text, '')), 'B')
  ) STORED;

CREATE INDEX IF NOT EXISTS law_chunks_search_vector_idx
  ON law_chunks USING gin (search_vector);
