import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../src/env.js";
import { fakePipeline } from "../src/jobs/fakePipeline.js";
import { handlers } from "../src/jobs/handlers.js";
import { drain } from "../src/jobs/runner.js";
import { dashboardRoutes } from "../src/routes/dashboard.js";
import { exampleChecklist as checklist } from "../src/visits/checklist.js";
import { setup } from "./helpers.js";

const part = (itemId: string, label: RegExp) => checklist.byId.get(itemId)!.parts.find((p) => label.test(p.label))!.id;
const REPLACEMENT = "9e18fc3f-02f8-4064-bc94-9179ee9393de";
const YES = part(REPLACEMENT, /^yes$/i);
const NOT_SURE = part(REPLACEMENT, /not sure/i);
const METER_FLAG = "flag-meter-cabinet-13_meter_cabinet_old.jpg";
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

describe("post-interview dashboard APIs (list, audit history, flag resolution)", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { t = await setup(); });
  afterAll(async () => {
    await t.db.close();
    await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await t.db.query("DELETE FROM visits");
    await t.db.query("DELETE FROM jobs");
  });

  async function seedProcessedVisit() {
    const id = (await t.as("anna").post("/api/visits")).body.visitId as string;
    await t.as("anna").post(`/api/visits/${id}/transcript`, {
      meetingName: "Becker Site Visit",
      segments: [
        { timeSeconds: 3.2, speaker: "Speaker 2", text: "The tiles are beaver tails I think." },
        { timeSeconds: 18.5, speaker: "Speaker 1", text: "We should replace this old meter cabinet." },
      ],
    });
    let up = request(t.app).post(`/api/visits/${id}/photos`).set("x-user-id", "anna");
    for (const name of ["13_meter_cabinet_old.jpg", "hak.jpg", "roof.jpg"]) {
      up = up.attach("photos", jpeg, { filename: name, contentType: "image/jpeg" });
    }
    expect((await up).status).toBe(202);
    await drain({ db: t.db, handlers, pipeline: fakePipeline() });
    return id;
  }

  it("GET /api/visits lists visits with readiness and provenance counts", async () => {
    const empty = await t.as("anna").get("/api/visits");
    expect(empty.status).toBe(200);
    expect(empty.body.visits).toEqual([]);

    const id = await seedProcessedVisit();
    const res = await t.as("anna").get("/api/visits");
    expect(res.status).toBe(200);
    expect(res.body.visits).toHaveLength(1);
    expect(res.body.visits[0]).toMatchObject({
      visitId: id,
      checklistName: "Becker Site Visit",
      processingStatus: "completed",
      photoCount: 3,
      segmentCount: 2,
      overrideCount: 0,
      summary: { readyForQuote: false, highFlagsCount: 1 },
    });
  });

  it("GET /api/visits/:id/audit returns full checklist tree, raw transcript, immutable facts, and override diffs", async () => {
    const id = await seedProcessedVisit();

    // Two sequential overrides on the same item → both kept in append-only history with diffs
    await t.as("anna").patch(`/api/visits/${id}/items/${REPLACEMENT}`, {
      value: NOT_SURE,
      note: "Checking with electrician first",
    });
    await t.as("ben").patch(`/api/visits/${id}/items/${REPLACEMENT}`, {
      value: YES,
      note: "Confirmed full cabinet replacement in BOM",
      resolveFlagIds: [METER_FLAG],
    });

    const audit = await t.as("anna").get(`/api/visits/${id}/audit`);
    expect(audit.status).toBe(200);
    expect(audit.body.visit.visitId).toBe(id);
    expect(audit.body.checklist.blocks.length).toBeGreaterThanOrEqual(4);
    expect(audit.body.transcript.segments).toHaveLength(2);
    expect(audit.body.facts.length).toBeGreaterThanOrEqual(2);
    expect(audit.body.overrides).toHaveLength(2);
    expect(audit.body.overrides[0]).toMatchObject({
      itemId: REPLACEMENT,
      displayValue: "Not sure",
      createdBy: "anna",
      note: "Checking with electrician first",
    });
    expect(audit.body.overrides[1]).toMatchObject({
      itemId: REPLACEMENT,
      previousDisplayValue: "Not sure",
      displayValue: "Yes",
      createdBy: "ben",
      note: "Confirmed full cabinet replacement in BOM",
    });
    expect(audit.body.flagResolutions).toHaveLength(1);
    expect(audit.body.flagResolutions[0]).toMatchObject({ flagId: METER_FLAG, createdBy: "ben" });
    expect(audit.body.timeline.some((e: { kind: string }) => e.kind === "item_overridden")).toBe(true);
    expect(audit.body.timeline.some((e: { kind: string }) => e.kind === "flag_resolved")).toBe(true);

    expect((await t.as("anna").get("/api/visits/00000000-0000-4000-8000-000000000000/audit")).status).toBe(404);
  });

  it("POST and DELETE /api/visits/:id/flags/:flagId/resolve resolve and reopen flags directly", async () => {
    const id = await seedProcessedVisit();
    const before = (await t.as("anna").get(`/api/visits/${id}`)).body;
    expect(before.summary.readyForQuote).toBe(false);

    const resolved = await t.as("anna").post(`/api/visits/${id}/flags/${encodeURIComponent(METER_FLAG)}/resolve`, {
      note: "Included €3,500 cabinet upgrade in offer",
    });
    expect(resolved.status).toBe(200);
    expect(resolved.body.summary.readyForQuote).toBe(true);
    expect(resolved.body.flags.find((f: { id: string }) => f.id === METER_FLAG)).toMatchObject({
      resolved: true,
      resolutionNote: "Included €3,500 cabinet upgrade in offer",
    });

    const reopened = await request(t.app)
      .delete(`/api/visits/${id}/flags/${encodeURIComponent(METER_FLAG)}/resolve`)
      .set("x-user-id", "anna");
    expect(reopened.status).toBe(200);
    expect(reopened.body.summary.readyForQuote).toBe(false);
    expect(reopened.body.flags.find((f: { id: string }) => f.id === METER_FLAG)).toMatchObject({
      resolved: false,
    });
  });
});

describe("/dashboard serves the built post-interview dashboard", () => {
  const dist = mkdtempSync(path.join(os.tmpdir(), "dash-dist-"));
  writeFileSync(path.join(dist, "index.html"), "<html><head><title>d</title></head><body></body></html>");
  mkdirSync(path.join(dist, "img"));
  writeFileSync(path.join(dist, "img", "cabinet.jpg"), "jpg");
  const app = express().use("/dashboard", dashboardRoutes(dist));

  it("/dashboard redirects to /dashboard/ and injects safe same-origin config", async () => {
    const redir = await request(app).get("/dashboard?user=ben");
    expect(redir.status).toBe(302);
    expect(redir.headers.location).toBe("/dashboard/?user=ben");

    const page = await request(app).get("/dashboard/?user=ben");
    expect(page.status).toBe(200);
    expect(page.text).toContain('<head><script>window.__REONIC_DASHBOARD__={"base":"","user":"ben"}</script>');

    const xss = await request(app).get("/dashboard/?user=%3C/script%3E");
    expect(xss.text).toContain('"user":"anna"');
    expect((await request(app).get("/dashboard/img/cabinet.jpg")).status).toBe(200);
  });

  it("missing dist folder returns 404 without crashing", async () => {
    const res = await request(express().use("/dashboard", dashboardRoutes(path.join(dist, "missing")))).get("/dashboard/");
    expect(res.status).toBe(404);
  });
});
