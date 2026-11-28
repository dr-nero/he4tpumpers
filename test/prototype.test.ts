import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { prototypeRoutes } from "../src/routes/prototype.js";

const appWith = (dist: string) => express().use("/app", prototypeRoutes(dist));

describe("/app serves the built prototype", () => {
  const dist = mkdtempSync(path.join(os.tmpdir(), "proto-dist-"));
  writeFileSync(path.join(dist, "index.html"), "<html><head><title>p</title></head><body></body></html>");
  mkdirSync(path.join(dist, "img"));
  writeFileSync(path.join(dist, "img", "roof.jpg"), "jpg");
  const app = appWith(dist);

  it("/app redirects to /app/ (keeps the query), which serves the scripted demo without API config", async () => {
    const redirect = await request(app).get("/app?mode=live");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toBe("/app/?mode=live");
    const page = await request(app).get("/app/");
    expect(page.status).toBe(200);
    expect(page.text).not.toContain("__SVC_API__");
    expect((await request(app).get("/app/img/roof.jpg")).status).toBe(200);
  });

  it("?mode=live injects same-origin config; an odd user falls back to anna", async () => {
    expect((await request(app).get("/app/?mode=live&user=ben")).text)
      .toContain('<head><script>window.__SVC_API__={"base":"","user":"ben"}</script>');
    expect((await request(app).get("/app/?mode=live&user=%3C/script%3E")).text).toContain('"user":"anna"');
  });

  it("no dist folder → 404, no crash", async () => {
    const res = await request(appWith(path.join(dist, "missing"))).get("/app/");
    expect(res.status).toBe(404);
  });
});
