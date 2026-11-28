import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineHandler, PermanentError } from "../src/jobs/handlers.js";
import { claim, complete, enqueue, fail, getJob, heartbeat, stats, sweep } from "../src/jobs/queue.js";
import { startWorker } from "../src/jobs/runner.js";
import { setup } from "./helpers.js";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.db.close(); });
beforeEach(async () => { await t.db.query("DELETE FROM jobs"); });

const until = async (check: () => Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const makeDue = (id: string) => t.db.query("UPDATE jobs SET run_at = now() WHERE id = $1", [id]);

describe("queue", () => {
  it("claims each job once, oldest first, and completes it", async () => {
    const a = await enqueue(t.db, "k", { n: 1 });
    const b = await enqueue(t.db, "k", { n: 2 });
    const claims = await Promise.all([claim(t.db, "w1", 30_000), claim(t.db, "w2", 30_000), claim(t.db, "w3", 30_000)]);
    const got = claims.filter(Boolean).map((j) => j!.id).sort();
    expect(got).toEqual([a.id, b.id].sort());
    const first = claims.find((j) => j?.id === a.id)!;
    expect(first).toMatchObject({ status: "running", attempts: 1, payload: { n: 1 } });
    expect(await complete(t.db, first)).toBe(true);
    expect((await getJob(t.db, a.id))!.status).toBe("done");
  });

  it("does not claim delayed jobs or other kinds", async () => {
    await enqueue(t.db, "k", {}, { delayMs: 60_000 });
    await enqueue(t.db, "other");
    expect(await claim(t.db, "w", 30_000, ["k"])).toBeNull();
  });

  it("dedupes on dedupeKey", async () => {
    const a = await enqueue(t.db, "k", {}, { dedupeKey: "photo:1" });
    const b = await enqueue(t.db, "k", {}, { dedupeKey: "photo:1" });
    expect(b.id).toBe(a.id);
    expect((await stats(t.db)).queued).toBe(1);
  });

  it("retries with backoff, then dead-letters after max attempts", async () => {
    const { id } = await enqueue(t.db, "k", {}, { maxAttempts: 2 });
    const j1 = (await claim(t.db, "w", 30_000))!;
    expect(await fail(t.db, j1, "boom")).toBe("queued");
    expect(await claim(t.db, "w", 30_000)).toBeNull(); // backoff: not due yet
    await makeDue(id);
    const j2 = (await claim(t.db, "w", 30_000))!;
    expect(j2.attempts).toBe(2);
    expect(await fail(t.db, j2, "boom again")).toBe("failed");
    expect(await getJob(t.db, id)).toMatchObject({ status: "failed", last_error: "boom again" });
  });

  it("permanent errors skip retries", async () => {
    await enqueue(t.db, "k");
    const j = (await claim(t.db, "w", 30_000))!;
    expect(await fail(t.db, j, "bad input", { permanent: true })).toBe("failed");
  });

  it("sweeps expired leases and fences out the stale worker", async () => {
    const { id } = await enqueue(t.db, "k");
    const stale = (await claim(t.db, "dead-worker", 1))!;
    await new Promise((r) => setTimeout(r, 20));
    expect(await sweep(t.db)).toBe(1);
    expect(await getJob(t.db, id)).toMatchObject({ status: "queued", last_error: "lease_expired" });

    const fresh = (await claim(t.db, "w2", 30_000))!;
    expect(fresh.attempts).toBe(2);
    expect(await complete(t.db, stale)).toBe(false); // old attempt can't overwrite
    expect(await heartbeat(t.db, stale, 30_000)).toBe(false);
    expect(await complete(t.db, fresh)).toBe(true);
  });

  it("a job that keeps killing its worker ends up failed", async () => {
    const { id } = await enqueue(t.db, "k", {}, { maxAttempts: 1 });
    await claim(t.db, "w", 1);
    await new Promise((r) => setTimeout(r, 20));
    await sweep(t.db);
    expect((await getJob(t.db, id))!.status).toBe("failed");
  });
});

describe("worker", () => {
  it("runs jobs, retries thrown errors, and fails permanent ones", async () => {
    const seen: number[] = [];
    const handlers = {
      ok: defineHandler(z.object({ n: z.number() }), async ({ n }) => { seen.push(n); }),
      flaky: defineHandler(z.object({}), async (_p, ctx) => { if (ctx.attempt < 2) throw new Error("flaky"); }),
      bad: defineHandler(z.object({}), async () => { throw new PermanentError("nope"); }),
    };
    const w = startWorker({ db: t.db, handlers, concurrency: 2, pollMs: 10, leaseMs: 5000 });
    try {
      await enqueue(t.db, "ok", { n: 1 });
      await enqueue(t.db, "ok", { n: "not a number" }); // fails zod -> permanent
      const flaky = await enqueue(t.db, "flaky");
      const bad = await enqueue(t.db, "bad");

      await until(async () => (await getJob(t.db, flaky.id))!.attempts === 1 && (await getJob(t.db, flaky.id))!.status === "queued");
      await makeDue(flaky.id);
      await until(async () => (await stats(t.db)).done === 2 && (await stats(t.db)).failed === 2);

      expect(seen).toEqual([1]);
      expect(await getJob(t.db, flaky.id)).toMatchObject({ status: "done", attempts: 2 });
      expect(await getJob(t.db, bad.id)).toMatchObject({ status: "failed", attempts: 1, last_error: "nope" });
    } finally {
      await w.stop(1000);
    }
  });

  it("heartbeats keep a long job's lease alive", async () => {
    const handlers = { slow: defineHandler(z.object({}), () => new Promise<void>((r) => setTimeout(r, 300))) };
    const w = startWorker({ db: t.db, handlers, concurrency: 1, pollMs: 10, leaseMs: 100, sweepEveryMs: 20 });
    try {
      const { id } = await enqueue(t.db, "slow");
      await until(async () => (await getJob(t.db, id))!.status === "done");
      expect((await getJob(t.db, id))!.attempts).toBe(1); // never swept
    } finally {
      await w.stop(1000);
    }
  });
});

describe("jobs API", () => {
  it("is admin-only", async () => {
    expect((await t.as("anna").get("/api/jobs/stats")).status).toBe(403);
  });

  it("enqueues known kinds, lists, and retries failed jobs", async () => {
    expect((await t.as("admin").post("/api/jobs", { kind: "nope" })).status).toBe(400);
    const created = await t.as("admin").post("/api/jobs", { kind: "example.sleep", payload: { ms: 1 } });
    expect(created.status).toBe(201);
    const id = created.body.job.id as string;

    expect((await t.as("admin").post(`/api/jobs/${id}/retry`)).status).toBe(409);
    const j = (await claim(t.db, "w", 30_000))!;
    await fail(t.db, j, "x", { permanent: true });
    const retried = await t.as("admin").post(`/api/jobs/${id}/retry`);
    expect(retried.body.job).toMatchObject({ status: "queued", attempts: 0 });

    expect((await t.as("admin").get("/api/jobs?status=queued")).body.jobs).toHaveLength(1);
    expect((await t.as("admin").get("/api/jobs/999999")).status).toBe(404);
  });
});
