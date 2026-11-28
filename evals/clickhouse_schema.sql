-- ClickHouse Analytics Schema & Eval Queries (Person 4 / Person 2)
-- Matches tables created & inserted by src/integrations/clickhouse.ts and evals/run_eval.ts

CREATE DATABASE IF NOT EXISTS he4tpumpers;

CREATE TABLE IF NOT EXISTS he4tpumpers.visit_runs
(
    run_id                 String,
    visit_id               LowCardinality(String),
    checklist_type         LowCardinality(String),
    processing_status      LowCardinality(String),
    completion_rate        Float32,
    filled_count           UInt32,
    missing_count          UInt32,
    conflict_count         UInt32,
    needs_human_count      UInt32,
    high_flags_count       UInt32,
    ready_for_quote        UInt8,
    latency_ms             UInt32,
    pipeline_version       LowCardinality(String),
    models_used            Array(String),
    partner_services_used  Array(String),
    recorded_at            DateTime64(3, 'UTC')
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(recorded_at)
ORDER BY (visit_id, recorded_at);

CREATE TABLE IF NOT EXISTS he4tpumpers.checklist_snapshots
(
    snapshot_id      String,
    visit_id         LowCardinality(String),
    trigger          LowCardinality(String),
    checklist_type   LowCardinality(String),
    ready_for_quote  UInt8,
    completion_rate  Float32,
    high_flags_count UInt32,
    payload_json     String,
    recorded_at      DateTime64(3, 'UTC')
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(recorded_at)
ORDER BY (visit_id, recorded_at);

CREATE TABLE IF NOT EXISTS he4tpumpers.eval_scores
(
    eval_run_id               String,
    mode                      LowCardinality(String),
    pipeline_version          LowCardinality(String),
    visit_id                  LowCardinality(String),
    difficulty                LowCardinality(String),
    overall_score             Float32,
    item_value_accuracy       Float32,
    status_accuracy           Float32,
    anti_hallucination_rate   Float32,
    evidence_grounding_rate   Float32,
    photo_slot_accuracy       Float32,
    photo_quality_accuracy    Float32,
    high_flag_recall          Float32,
    all_flag_recall           Float32,
    conflict_recall           Float32,
    ready_for_quote_match     UInt8,
    hallucinated_items        UInt32,
    unexpected_high_flags     UInt32,
    failure_count             UInt32,
    latency_ms                UInt32,
    failures_json             String,
    recorded_at               DateTime64(3, 'UTC')
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(recorded_at)
ORDER BY (eval_run_id, visit_id, recorded_at);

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
