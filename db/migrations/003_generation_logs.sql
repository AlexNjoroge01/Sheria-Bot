-- Phase 4: provider/model usage log for the admin dashboard.
-- Deliberately no question text or answer text.

CREATE TABLE IF NOT EXISTS generation_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  category      TEXT NOT NULL
                CHECK (category IN ('traffic_stop','arrest','search','protest',
                                    'detention','general_rights','unclear')),
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('ok', 'failed')),
  input_tokens  INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  total_tokens  INT NOT NULL DEFAULT 0,
  latency_ms    INT NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS generation_logs_created_idx ON generation_logs(created_at);
CREATE INDEX IF NOT EXISTS generation_logs_provider_idx ON generation_logs(provider, model);
