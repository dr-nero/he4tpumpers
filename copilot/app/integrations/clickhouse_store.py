"""ClickHouse event store.

Buffers events in memory and flushes them in batches (ClickHouse prefers few large
inserts over many small ones). Falls back to a no-op store when not configured so the
app still runs on a laptop without a database.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from datetime import datetime, timezone
from typing import Any

from app.config import Settings  # noqa: F401

log = logging.getLogger(__name__)

EVENTS_DDL = """
CREATE TABLE IF NOT EXISTS events (
    ts          DateTime64(3, 'UTC'),
    event       LowCardinality(String),
    path        String,
    status      UInt16,
    duration_ms Float32,
    props       String
) ENGINE = MergeTree
ORDER BY (event, ts)
"""

COLUMNS = ["ts", "event", "path", "status", "duration_ms", "props"]


class EventStore:
    """Thread-safe buffered writer + simple query helpers."""

    def __init__(self, client: Any | None, batch_size: int = 50, flush_interval_s: float = 2.0):
        self._client = client
        self._buf: list[list[Any]] = []
        self._lock = threading.Lock()
        self._batch_size = batch_size
        self._flush_interval_s = flush_interval_s
        self._last_flush = time.monotonic()

    @property
    def enabled(self) -> bool:
        return self._client is not None

    def init_schema(self) -> None:
        if self._client is not None:
            self._client.command(EVENTS_DDL)

    def log(self, event: str, path: str = "", status: int = 0, duration_ms: float = 0.0,
            **props: Any) -> None:
        if self._client is None:
            return
        row = [datetime.now(timezone.utc), event, path, int(status), float(duration_ms),
               json.dumps(props, default=str)]
        with self._lock:
            self._buf.append(row)
            due = (len(self._buf) >= self._batch_size
                   or time.monotonic() - self._last_flush >= self._flush_interval_s)
        if due:
            self.flush()

    def flush(self) -> int:
        if self._client is None:
            return 0
        with self._lock:
            rows, self._buf = self._buf, []
            self._last_flush = time.monotonic()
        if not rows:
            return 0
        try:
            self._client.insert("events", rows, column_names=COLUMNS)
        except Exception:  # never let telemetry take the app down
            log.exception("ClickHouse insert failed; dropped %d events", len(rows))
            return 0
        return len(rows)

    def query(self, sql: str, parameters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        """Run a read query. Use {name:Type} placeholders + parameters, never f-strings."""
        if self._client is None:
            return []
        result = self._client.query(sql, parameters=parameters or {})
        return [dict(zip(result.column_names, row)) for row in result.result_rows]

    def recent_events(self, limit: int = 50) -> list[dict[str, Any]]:
        self.flush()
        return self.query(
            "SELECT ts, event, path, status, duration_ms, props FROM events "
            "ORDER BY ts DESC LIMIT {limit:UInt32}",
            {"limit": limit},
        )

    def event_counts(self, minutes: int = 60) -> list[dict[str, Any]]:
        self.flush()
        return self.query(
            "SELECT event, count() AS n, round(avg(duration_ms), 1) AS avg_ms FROM events "
            "WHERE ts > now() - INTERVAL {m:UInt32} MINUTE GROUP BY event ORDER BY n DESC",
            {"m": minutes},
        )


def build_event_store(settings: Settings) -> EventStore:
    if not settings.clickhouse_host:
        log.warning("CLICKHOUSE_HOST not set: telemetry disabled (no-op store)")
        return EventStore(None)
    import clickhouse_connect

    client = clickhouse_connect.get_client(
        host=settings.clickhouse_host,
        port=settings.clickhouse_port,
        username=settings.clickhouse_user,
        password=settings.clickhouse_password,
        secure=settings.clickhouse_secure,
        database=settings.clickhouse_database,
    )
    store = EventStore(client)
    store.init_schema()
    return store
