-- Phase 7: standalone-question answer cache.
-- Key = SHA-256(normalized question + corpus_version); refusals/failures are
-- never stored. corpus_version changes naturally invalidate old keys.

CREATE TABLE IF NOT EXISTS answer_cache (
  key            TEXT PRIMARY KEY,
  answer         JSONB NOT NULL,
  category       TEXT NOT NULL
                 CHECK (category IN ('traffic_stop','arrest','search','protest',
                                     'detention','general_rights','unclear')),
  corpus_version TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS answer_cache_expires_idx ON answer_cache(expires_at);
