-- Phase 9.1: saved conversation memory (owner-requested).
-- Conversations and their turns are stored per user so a chat can be reopened
-- later and the assistant can reference earlier turns. Deleting a conversation
-- cascades its turns. `question_logs`/`generation_logs` remain text-free.

CREATE TABLE IF NOT EXISTS conversations (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS conversations_user_updated_idx
  ON conversations (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS conversation_turns (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  -- Stable id from the browser; makes retries/idempotent syncs safe.
  client_turn_id  TEXT NOT NULL,
  question        TEXT NOT NULL,
  answer          JSONB,
  category        TEXT
                  CHECK (category IS NULL OR category IN
                    ('traffic_stop','arrest','search','protest',
                     'detention','general_rights','unclear')),
  outcome         TEXT NOT NULL DEFAULT 'ok'
                  CHECK (outcome IN
                    ('ok','no_grounding','clarification','citation_failed','error')),
  cached          BOOLEAN NOT NULL DEFAULT false,
  elapsed_ms      INT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, client_turn_id)
);

CREATE INDEX IF NOT EXISTS conversation_turns_conversation_idx
  ON conversation_turns (conversation_id, created_at);
