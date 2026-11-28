import type { Db } from "../db.js";

// Postgres-backed job queue. All timestamps come from the database clock (now()), never the
// worker's, so workers on different machines agree on leases and run_at.
//
// Fencing: every claim increments `attempts`. complete/fail/heartbeat only touch the row when
// (id, attempts, status='running') still match, so a worker whose lease expired and whose job was
// swept and re-claimed by someone else can't overwrite the newer attempt's result.

type Q = Pick<Db, "query">;

export type JobStatus = "queued" | "running" | "done" | "failed";
export type Job = {
  id: string;
  kind: string;
  payload: unknown;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  run_at: string;
  locked_by: string | null;
  lease_until: string | null;
  last_error: string | null;
  created_at: string;
  finished_at: string | null;
};

const COLS = `id::text AS id, kind, payload, status, attempts, max_attempts, run_at, locked_by,
  lease_until, last_error, created_at, finished_at`;

export type EnqueueOpts = {
  /** Same key twice -> one job (the existing one is returned). */
  dedupeKey?: string;
  maxAttempts?: number;
  delayMs?: number;
  /** Links the job to a visit / photo, so the visit's processingStatus can be read from its jobs. */
  visitId?: string;
  photoId?: string;
};

/** Pass a transaction as `q` to enqueue atomically with your own writes. */
export async function enqueue(q: Q, kind: string, payload: unknown = {}, opts: EnqueueOpts = {}): Promise<Job> {
  const { rows } = await q.query<Job>(
    `INSERT INTO jobs (kind, payload, dedupe_key, max_attempts, run_at, visit_id, photo_id)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5::float8), $6, $7)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING ${COLS}`,
    [kind, JSON.stringify(payload), opts.dedupeKey ?? null, opts.maxAttempts ?? 5, (opts.delayMs ?? 0) / 1000,
      opts.visitId ?? null, opts.photoId ?? null],
  );
  if (rows[0]) return rows[0];
  const existing = await q.query<Job>(`SELECT ${COLS} FROM jobs WHERE dedupe_key = $1`, [opts.dedupeKey]);
  return existing.rows[0]!;
}

/**
 * Claim the next due job, or null. One statement, so no transaction is held open while the
 * handler runs: the lease (not a row lock) is what keeps the job ours.
 */
export async function claim(q: Q, workerId: string, leaseMs: number, kinds?: string[]): Promise<Job | null> {
  const { rows } = await q.query<Job>(
    `UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_by = $1,
       lease_until = now() + make_interval(secs => $2::float8), updated_at = now()
     WHERE id = (
       SELECT id FROM jobs
       WHERE status = 'queued' AND run_at <= now() AND ($3::text[] IS NULL OR kind = ANY($3::text[]))
       ORDER BY run_at, id
       FOR UPDATE SKIP LOCKED
       LIMIT 1)
     RETURNING ${COLS}`,
    [workerId, leaseMs / 1000, kinds ?? null],
  );
  return rows[0] ?? null;
}

/** Extend the lease. false = we no longer own the job (it was swept); stop working on it. */
export async function heartbeat(q: Q, job: Pick<Job, "id" | "attempts">, leaseMs: number): Promise<boolean> {
  const { rows } = await q.query(
    `UPDATE jobs SET lease_until = now() + make_interval(secs => $3::float8), updated_at = now()
     WHERE id = $1 AND attempts = $2 AND status = 'running' RETURNING id`,
    [job.id, job.attempts, leaseMs / 1000],
  );
  return rows.length > 0;
}

/**
 * Call inside the transaction that saves a job's results: locks the job row and returns false if this
 * attempt no longer owns it (lease expired and it was swept or re-claimed). Then save nothing.
 */
export async function ownsLease(q: Q, job: { jobId: string; attempt: number }): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT id FROM jobs WHERE id = $1 AND attempts = $2 AND status = 'running' FOR UPDATE`,
    [job.jobId, job.attempt],
  );
  return rows.length > 0;
}

export async function complete(q: Q, job: Pick<Job, "id" | "attempts">): Promise<boolean> {
  const { rows } = await q.query(
    `UPDATE jobs SET status = 'done', lease_until = NULL, last_error = NULL, -- locked_by kept: who ran it
       finished_at = now(), updated_at = now()
     WHERE id = $1 AND attempts = $2 AND status = 'running' RETURNING id`,
    [job.id, job.attempts],
  );
  return rows.length > 0;
}

/** Exponential backoff with jitter: ~2s, 4s, 8s ... capped at 10 min. */
export function backoffMs(attempt: number): number {
  const base = Math.min(1000 * 2 ** attempt, 10 * 60_000);
  return Math.round(base / 2 + Math.random() * (base / 2));
}

/**
 * Record a failure. Retries with backoff while attempts remain; `permanent` (or out of attempts)
 * moves the job to 'failed'. Returns the new status, or null if we no longer owned the job.
 */
export async function fail(
  q: Q,
  job: Pick<Job, "id" | "attempts">,
  error: string,
  opts: { permanent?: boolean } = {},
): Promise<JobStatus | null> {
  const { rows } = await q.query<{ status: JobStatus }>(
    `UPDATE jobs SET
       status      = CASE WHEN $4 OR attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
       run_at      = CASE WHEN $4 OR attempts >= max_attempts THEN run_at
                          ELSE now() + make_interval(secs => $5::float8) END,
       finished_at = CASE WHEN $4 OR attempts >= max_attempts THEN now() ELSE NULL END,
       locked_by = NULL, lease_until = NULL, last_error = $3, updated_at = now()
     WHERE id = $1 AND attempts = $2 AND status = 'running'
     RETURNING status`,
    [job.id, job.attempts, error.slice(0, 2000), opts.permanent ?? false, backoffMs(job.attempts) / 1000],
  );
  return rows[0]?.status ?? null;
}

/**
 * Recover jobs whose worker died (lease ran out without a heartbeat). The lost run counts as an
 * attempt, so a job that crashes its worker every time still ends up in 'failed'.
 * Safe to run from every worker at once (SKIP LOCKED). Returns how many rows it touched.
 */
export async function sweep(q: Q, limit = 100): Promise<number> {
  const { rows } = await q.query(
    `UPDATE jobs SET
       status      = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
       finished_at = CASE WHEN attempts >= max_attempts THEN now() ELSE NULL END,
       run_at = now(), locked_by = NULL, lease_until = NULL,
       last_error = 'lease_expired', updated_at = now()
     WHERE id IN (
       SELECT id FROM jobs
       WHERE status = 'running' AND lease_until < now()
       ORDER BY lease_until
       FOR UPDATE SKIP LOCKED
       LIMIT $1)
     RETURNING id`,
    [limit],
  );
  return rows.length;
}

/** Manual retry of a dead job: fresh attempt budget. */
export async function retry(q: Q, id: string): Promise<Job | null> {
  const { rows } = await q.query<Job>(
    `UPDATE jobs SET status = 'queued', attempts = 0, run_at = now(), last_error = NULL,
       finished_at = NULL, updated_at = now()
     WHERE id = $1 AND status = 'failed' RETURNING ${COLS}`,
    [id],
  );
  return rows[0] ?? null;
}

export async function getJob(q: Q, id: string): Promise<Job | null> {
  const { rows } = await q.query<Job>(`SELECT ${COLS} FROM jobs WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listJobs(q: Q, opts: { status?: JobStatus; limit?: number } = {}): Promise<Job[]> {
  const { rows } = await q.query<Job>(
    `SELECT ${COLS} FROM jobs WHERE ($1::text IS NULL OR status = $1) ORDER BY id DESC LIMIT $2`,
    [opts.status ?? null, opts.limit ?? 50],
  );
  return rows;
}

export async function stats(q: Q): Promise<Record<JobStatus, number>> {
  const { rows } = await q.query<{ status: JobStatus; n: number }>(
    `SELECT status, count(*)::int AS n FROM jobs GROUP BY status`,
  );
  const out: Record<JobStatus, number> = { queued: 0, running: 0, done: 0, failed: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}
