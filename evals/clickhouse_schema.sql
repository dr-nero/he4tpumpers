-- ClickHouse Analytics Schema & Eval Queries (Person 4 / Person 2)
-- Matches VisitEvalLogRow inserted by src/integrations/clickhouse.ts and evals/run_eval.ts

CREATE DATABASE IF NOT EXISTS he4tpumpers;

CREATE TABLE IF NOT EXISTS he4tpumpers.visit_runs
(
    recorded_at       DateTime64(3, 'UTC'),
    visit_id          LowCardinality(String),
    checklist_type    LowCardinality(String),
    completion_rate   Float32,
    high_flags_count  UInt16,
    latency_ms        UInt32,
    pipeline_version  LowCardinality(String)
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(recorded_at)
ORDER BY (pipeline_version, visit_id, recorded_at);

-- Query 1: Compare modular pipeline vs. single-giant-prompt baseline across all visits
-- SELECT
--     pipeline_version,
--     count()                                AS runs,
--     round(avg(completion_rate) * 100, 1)   AS avg_completion_pct,
--     round(avg(high_flags_count), 2)        AS avg_high_flags,
--     round(quantile(0.5)(latency_ms), 0)    AS p50_latency_ms,
--     round(quantile(0.95)(latency_ms), 0)   AS p95_latency_ms
-- FROM he4tpumpers.visit_runs
-- GROUP BY pipeline_version
-- ORDER BY pipeline_version;

-- Query 2: Per-visit high-cost flag detection & completion trends (latest run per version)
-- SELECT
--     visit_id,
--     pipeline_version,
--     argMax(completion_rate, recorded_at)   AS latest_completion_rate,
--     argMax(high_flags_count, recorded_at)  AS latest_high_flags,
--     argMax(latency_ms, recorded_at)        AS latest_latency_ms
-- FROM he4tpumpers.visit_runs
-- GROUP BY visit_id, pipeline_version
-- ORDER BY visit_id, pipeline_version;
