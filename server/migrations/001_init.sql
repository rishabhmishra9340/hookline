CREATE TABLE projects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Only a SHA-256 of the key is stored. Keys are long and random, so a slow
-- password hash would add latency to every request without adding security.
CREATE TABLE api_keys (
  key_hash   text PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE endpoints (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  name               text NOT NULL,
  url                text NOT NULL,
  secret             text NOT NULL,
  event_types        text[] NOT NULL DEFAULT '{}',   -- empty = every type
  enabled            boolean NOT NULL DEFAULT true,
  max_in_flight      int NOT NULL DEFAULT 5 CHECK (max_in_flight BETWEEN 1 AND 100),
  breaker_state      text NOT NULL DEFAULT 'closed' CHECK (breaker_state IN ('closed', 'open', 'half_open')),
  breaker_failures   int NOT NULL DEFAULT 0,
  breaker_open_until timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX endpoints_project ON endpoints (project_id);

CREATE TABLE events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  type            text NOT NULL,
  payload         jsonb NOT NULL,
  idempotency_key text,
  request_hash    text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, idempotency_key)
);
CREATE INDEX events_feed ON events (project_id, created_at DESC, id DESC);

CREATE TABLE deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  event_id        uuid NOT NULL REFERENCES events ON DELETE CASCADE,
  endpoint_id     uuid NOT NULL REFERENCES endpoints ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'in_flight', 'succeeded', 'dead')),
  attempt_count   int NOT NULL DEFAULT 0,   -- lifetime; never reset
  attempts_left   int NOT NULL,             -- refilled by a replay
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until    timestamptz,
  lock_token      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  UNIQUE (event_id, endpoint_id)
);
-- Partial indexes keep the queue's hot path small however much history piles up.
CREATE INDEX deliveries_due       ON deliveries (endpoint_id, next_attempt_at) WHERE status = 'pending';
CREATE INDEX deliveries_in_flight ON deliveries (endpoint_id, locked_until)    WHERE status = 'in_flight';
CREATE INDEX deliveries_dead      ON deliveries (project_id, endpoint_id)      WHERE status = 'dead';
CREATE INDEX deliveries_feed      ON deliveries (project_id, created_at DESC, id DESC);

CREATE TABLE attempts (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id    uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  delivery_id   uuid NOT NULL REFERENCES deliveries ON DELETE CASCADE,
  number        int NOT NULL,
  ok            boolean NOT NULL,
  status_code   int,
  error         text,
  response_body text,
  duration_ms   int NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attempts_delivery ON attempts (delivery_id, number);
CREATE INDEX attempts_recent   ON attempts (project_id, created_at);
