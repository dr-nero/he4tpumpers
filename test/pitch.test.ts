import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "../src/env.js";
import { setup } from "./helpers.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("pitch deck static presentation (/pitch/) and markdown deck", () => {
  let t: Awaited<ReturnType<typeof setup>>;

  beforeAll(async () => {
    t = await setup();
  });

  afterAll(async () => {
    await t.db.close();
    await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  });

  it("redirects GET /pitch cleanly with 301 to /pitch/", async () => {
    const res = await request(t.app).get("/pitch");
    expect(res.status).toBe(301);
    expect(res.headers.location).toMatch(/\/pitch\/$/);
  });

  it("serves the interactive 10-slide HTML5 pitch deck at GET /pitch/ with all key sections and live links", async () => {
    const res = await request(t.app).get("/pitch/");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");

    // All 10 slides present
    for (let i = 1; i <= 10; i += 1) {
      expect(res.text).toContain(`data-slide="${i}"`);
    }

    // Core pitch sections, metrics, partners, and live demo/repo links
    for (const token of [
      "HE4TPUMPERS",
      "Reonic Site Visit Copilot",
      "The Problem",
      "The Solution",
      "95.3%",
      "97.0%",
      "89.9%",
      "0 / 78",
      "quickCheck",
      "FOR UPDATE SKIP LOCKED",
      "decide.ts",
      "IMG_4101.jpg",
      "conditionalAction",
      "Distil Labs",
      "Qwen3-1.7B",
      "whisper.cpp",
      "Aikido",
      "ClickHouse",
      "Tavily",
      "VDE-AR-N 4100",
      "TRGS 519",
      "Vonage",
      "Gradium",
      "https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app",
      "https://github.com/dr-nero/he4tpumpers",
      'href="/"',
      'href="/onsite/"',
      'href="/app/"',
      'href="/dashboard/"',
      "@media print",
    ]) {
      expect(res.text).toContain(token);
    }
  });

  it("includes the complete 10-slide markdown pitch deck in docs/PITCH_DECK.md", async () => {
    const md = await readFile(path.join(repoRoot, "docs/PITCH_DECK.md"), "utf8");
    for (let i = 1; i <= 10; i += 1) {
      expect(md).toContain(`## Slide ${i} —`);
    }
    for (const token of [
      "95.3%",
      "97.0%",
      "89.9%",
      "0/78",
      "Distil Labs",
      "Aikido",
      "https://he4tpumpers-api-lkjamhgkqa-ey.a.run.app",
      "https://github.com/dr-nero/he4tpumpers",
      "Speaker Notes",
    ]) {
      expect(md).toContain(token);
    }
  });
});
