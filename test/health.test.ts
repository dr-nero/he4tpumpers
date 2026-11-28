import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.db.close(); });

describe("health", () => {
  it("is up and the database answers", async () => {
    expect((await t.anon.get("/health")).status).toBe(200);
    expect((await t.anon.get("/ready")).body).toEqual({ ok: true });
  });
});

describe("auth", () => {
  it("returns the current user from the session, not from the request body", async () => {
    const res = await t.as("anna").get("/api/me");
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({ id: "anna", name: "Anna", role: "member" });
  });

  it("rejects missing and unknown users with 401", async () => {
    expect((await t.anon.get("/api/me")).status).toBe(401);
    expect((await t.as("nobody").get("/api/me")).status).toBe(401);
  });

  it("returns JSON 404 for unknown API routes", async () => {
    const res = await t.as("anna").get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
  });
});
