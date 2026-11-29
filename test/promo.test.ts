import { rm } from "node:fs/promises";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "../src/env.js";
import { setup } from "./helpers.js";

describe("promo video review page & entry page link", () => {
  let t: Awaited<ReturnType<typeof setup>>;

  beforeAll(async () => {
    t = await setup();
  });

  afterAll(async () => {
    await t.db.close();
    await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  });

  it("links to /promo/ at the bottom of the entry page", async () => {
    const res = await request(t.app).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain('href="/promo/"');
    expect(res.text).toContain("Promo Video Options");
    // Confirm the link appears near the bottom (after the dev drawer)
    expect(res.text.indexOf('href="/promo/"')).toBeGreaterThan(res.text.indexOf("dev-drawer"));
  });

  it("serves the promo review studio at /promo/ with all 4 modules and 3 assembled cuts", async () => {
    const redirect = await request(t.app).get("/promo");
    expect(redirect.status).toBe(301);

    const res = await request(t.app).get("/promo/");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    for (const token of [
      "https://storage.googleapis.com/berlinhack26ber-4288-promo",
      "jury_pitch_2min.mp4",
      "opener_arrival.mp4",
      "core_visit.mp4",
      "offline_basement.mp4",
      "heritage_whatsapp_closer.mp4",
      "cut_a_tech_offline_1m55s.mp4",
      "cut_b_story_closer_1m55s.mp4",
      "cut_c_highlight_1m25s.mp4",
    ]) {
      expect(res.text).toContain(token);
    }
  });
});
