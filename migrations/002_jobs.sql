-- Background jobs. Claimed by worker processes with FOR UPDATE SKIP LOCKED.
--   queued  -> waiting for run_at
--   running -> claimed; lease_until is the deadline, extended by heartbeats
--   done    -> handler succeeded
--   failed  -> out of attempts (dead letter); retry via POST /api/jobs/:id/retry
CREATE TABLE jobs (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL,
  payload      jsonb NOT NULL DEFAULT '{}',
  dedupe_key   text UNIQUE,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts     int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  run_at       timestamptz NOT NULL DEFAULT now(),
  locked_by    text,
  lease_until  timestamptz,
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);

-- Claim path: next queued job that is due.
CREATE INDEX jobs_queued_idx ON jobs (run_at, id) WHERE status = 'queued';

-- Sweep path: running jobs whose lease ran out.
CREATE INDEX jobs_running_lease_idx ON jobs (lease_until) WHERE status = 'running';
