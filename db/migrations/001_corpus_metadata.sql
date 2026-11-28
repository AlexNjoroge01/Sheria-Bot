-- Phase 1: corpus metadata, per-chunk content hashes, unique provision keys.
-- Idempotent: safe to run against an existing database.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── corpus_version on law_sources ─────────────────────────────────────
ALTER TABLE law_sources ADD COLUMN IF NOT EXISTS corpus_version TEXT;
UPDATE law_sources
   SET corpus_version = COALESCE(corpus_version, last_verified_date::text, 'legacy')
 WHERE corpus_version IS NULL;
ALTER TABLE law_sources ALTER COLUMN corpus_version SET DEFAULT 'unversioned';
ALTER TABLE law_sources ALTER COLUMN corpus_version SET NOT NULL;

-- ── content_hash on law_chunks ────────────────────────────────────────
ALTER TABLE law_chunks ADD COLUMN IF NOT EXISTS content_hash TEXT;
UPDATE law_chunks
   SET content_hash = encode(digest(chunk_text, 'sha256'), 'hex')
 WHERE content_hash IS NULL;
ALTER TABLE law_chunks ALTER COLUMN content_hash SET NOT NULL;

-- Keep the newest row if an older ingestion produced duplicate provision keys.
DELETE FROM law_chunks a
USING law_chunks b
WHERE a.source_id = b.source_id
  AND a.section_reference = b.section_reference
  AND (a.created_at, a.id) > (b.created_at, b.id);

CREATE UNIQUE INDEX IF NOT EXISTS law_chunks_source_section_key
  ON law_chunks(source_id, section_reference);
