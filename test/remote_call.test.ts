import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createDb } from "../src/db.js";
import { env } from "../src/env.js";
import { handlers } from "../src/jobs/handlers.js";
import type { Pipeline } from "../src/jobs/pipeline.js";
import { drain } from "../src/jobs/runner.js";
import { onsiteRoutes } from "../src/routes/onsite.js";
import { remoteRoutes } from "../src/routes/remote.js";
import { exampleChecklist } from "../src/visits/checklist.js";
import { setup } from "./helpers.js";

const METER_PHOTOS = "9b1143a1-f60c-4c6a-8344-c20a9f6817ee";
const METER_SLOT = exampleChecklist.byId.get(METER_PHOTOS)!.parts[0]!.id;
const REPLACEMENT = "9e18fc3f-02f8-4064-bc94-9179ee9393de";
const REPLACEMENT_YES = "b174a574-ffc1-40ec-9b8d-82e9fa590dd1";

async function makeSharpJpeg(): Promise<Buffer> {
  const w = 128;
  const h = 128;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bright = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0;
      const v = bright ? 205 : 55;
      const idx = (y * w + x) * 3;
      raw[idx] = v;
      raw[idx + 1] = v;
      raw[idx + 2] = v;
    }
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}

async function makeDarkJpeg(): Promise<Buffer> {
  return sharp({
    create: { width: 120, height: 120, channels: 3, background: { r: 8, g: 8, b: 8 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
}

const fakePipeline: Pipeline = {
  models: ["fake-gemini-4"],
  parseTranscript: async () => [],
  analyzePhoto: async ({ file }) => {
    if (file.includes("meter")) {
      return {
        analysis: {
          file,
          qualityOk: true,
          qualityIssues: [],
          assignedItemId: METER_PHOTOS,
          assignedPartId: METER_SLOT,
          detectedCategory: "meter_cabinet",
          observations: ["Outdated screw-fuse cabinet captured over remote video call"],
          hazardsDetected: ["outdated_meter_cabinet_screw_fuses"],
          confidence: 0.94,
        },
        facts: [
          {
            fieldHint: REPLACEMENT,
            value: REPLACEMENT_YES,
            confidence: 0.91,
            source: "photo",
            evidenceRef: { type: "photo", file, caption: "screw fuses visible in remote snap" },
          },
        ],
      };
    }
    return {
      analysis: {
        file,
        qualityOk: true,
        qualityIssues: [],
        assignedItemId: null,
        assignedPartId: null,
        detectedCategory: "general",
        observations: ["Remote room overview"],
        hazardsDetected: [],
        confidence: 0.82,
      },
      facts: [],
    };
  },
};

function openSseCollector(url: string, headers: Record<string, string> = {}) {
  const controller = new AbortController();
  const events: Array<{ event: string; id?: string; data: unknown }> = [];
  const waiters: Array<() => void> = [];

  const notify = () => {
    while (waiters.length > 0) waiters.shift()!();
  };

  const ready = (async () => {
    const res = await fetch(url, {
      headers: { Accept: "text/event-stream", ...headers },
      signal: controller.signal,
    });
    if (!res.ok || !res.body) throw new Error(`SSE failed with ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    const pump = async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const frames = buf.split("\n\n");
          buf = frames.pop() ?? "";
          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(":")) continue;
            let evName = "message";
            let id: string | undefined;
            const dataLines: string[] = [];
            for (const line of frame.split("\n")) {
              if (line.startsWith("event:")) evName = line.slice(6).trim();
              else if (line.startsWith("id:")) id = line.slice(3).trim();
              else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
            }
            const rawData = dataLines.join("\n");
            let parsed: unknown = rawData;
            try {
              parsed = JSON.parse(rawData);
            } catch {
              // raw string fallback
            }
            events.push({ event: evName, ...(id ? { id } : {}), data: parsed });
            notify();
          }
        }
      } catch {
        // aborted on close
      }
    };
    void pump();
  })();

  const waitFor = async (
    predicate: (ev: { event: string; id?: string; data: unknown }) => boolean,
    timeoutMs = 3000,
  ) => {
    await ready;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = events.find(predicate);
      if (hit) return hit;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(100, Math.max(10, deadline - Date.now())));
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    throw new Error(`Timed out waiting for SSE event. Received: ${JSON.stringify(events)}`);
  };

  return {
    ready,
    events,
    waitFor,
    close: () => controller.abort(),
  };
}

describe("/remote and /onsite?embed=1 SPA route serving", () => {
  const remoteDist = mkdtempSync(path.join(os.tmpdir(), "remote-dist-"));
  const onsiteDist = mkdtempSync(path.join(os.tmpdir(), "onsite-embed-dist-"));
  writeFileSync(path.join(remoteDist, "index.html"), "<html><head><title>remote</title></head><body></body></html>");
  mkdirSync(path.join(remoteDist, "demo"));
  writeFileSync(path.join(remoteDist, "demo", "meter.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  writeFileSync(path.join(onsiteDist, "index.html"), "<html><head><title>onsite</title></head><body></body></html>");

  const app = express()
    .use("/remote", remoteRoutes(remoteDist))
    .use("/onsite", onsiteRoutes(onsiteDist));

  afterAll(async () => {
    await Promise.all([
      rm(remoteDist, { recursive: true, force: true }),
      rm(onsiteDist, { recursive: true, force: true }),
    ]);
  });

  it("redirects /remote to /remote/ and injects XSS-safe host config", async () => {
    const redir = await request(app).get("/remote?user=ben&visit=visit-123&new=1");
    expect(redir.status).toBe(302);
    expect(redir.headers.location).toBe("/remote/?user=ben&visit=visit-123&new=1");

    const page = await request(app).get("/remote/?user=ben&visit=visit-123&new=1");
    expect(page.status).toBe(200);
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.text).toContain(
      '<head><script>window.__REONIC_REMOTE__={"mode":"host","base":"","user":"ben","visitId":"visit-123","newVisit":true}</script>',
    );

    const xss = await request(app).get("/remote/?user=%3C/script%3E&visit=%3Cimg%3E");
    expect(xss.status).toBe(200);
    expect(xss.text).toContain('window.__REONIC_REMOTE__={"mode":"host","base":"","user":"anna"}');
    expect(xss.text).not.toContain("<img");

    expect((await request(app).get("/remote/demo/meter.jpg")).status).toBe(200);
  });

  it("serves /remote/join/:token with guest config and no-leak headers, rejecting bad tokens", async () => {
    const guest = await request(app).get("/remote/join/AbCdEfGh12345678_-");
    expect(guest.status).toBe(200);
    expect(guest.headers["cache-control"]).toBe("no-store");
    expect(guest.headers["referrer-policy"]).toBe("no-referrer");
    expect(guest.text).toContain(
      '<head><script>window.__REONIC_REMOTE__={"mode":"guest","base":"","token":"AbCdEfGh12345678_-"}</script>',
    );

    expect((await request(app).get("/remote/join/short")).status).toBe(404);
    expect((await request(app).get("/remote/join/bad!token$chars")).status).toBe(404);
  });

  it("injects embed:true on /onsite/?embed=1", async () => {
    const embedded = await request(app).get("/onsite/?visit=v-42&user=anna&embed=1");
    expect(embedded.status).toBe(200);
    expect(embedded.text).toContain(
      '<head><script>window.__REONIC_ONSITE__={"base":"","user":"anna","visitId":"v-42","embed":true}</script>',
    );
  });

  it("returns 404 cleanly when remote dist folder is missing", async () => {
    const res = await request(express().use("/remote", remoteRoutes(path.join(remoteDist, "missing")))).get(
      "/remote/",
    );
    expect(res.status).toBe(404);
  });
});

describe("Remote Video Call backend APIs, signaling, SSE & homeowner photo snaps", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  let sharpJpeg: Buffer;
  let darkJpeg: Buffer;

  beforeAll(async () => {
    t = await setup();
    [sharpJpeg, darkJpeg] = await Promise.all([makeSharpJpeg(), makeDarkJpeg()]);
    await rm(env.UPLOAD_DIR, { recursive: true, force: true });
  });

  afterAll(async () => {
    await t.db.close();
  });

  it("creates, lists, inspects, and revokes remote video call sessions safely", async () => {
    const visitRes = await t.as("anna").post("/api/visits", {
      customerName: "Familie Schmidt",
      siteAddress: "Lindenallee 18, 10117 Berlin",
      customerPhone: "+491701112233",
      projectTags: ["PV", "Heat Pump"],
      recordingConsent: true,
    });
    expect(visitRes.status).toBe(201);
    const visitId = visitRes.body.visitId as string;

    const created = await t.as("anna").post(`/api/visits/${visitId}/remote-sessions`, {
      maxPhotos: 10,
      ttlHours: 4,
      guestLabel: "Herr Schmidt Phone",
      baseUrl: "https://demo.reonic.local",
    });
    expect(created.status).toBe(201);
    expect(created.body.sessionId).toBeTruthy();
    expect(created.body.token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(created.body.joinPath).toBe(`/remote/join/${created.body.token}`);
    expect(created.body.joinUrl).toBe(`https://demo.reonic.local/remote/join/${created.body.token}`);
    expect(created.body.status).toBe("waiting");
    expect(created.body.maxPhotos).toBe(10);
    expect(Array.isArray(created.body.iceServers)).toBe(true);
    expect(created.body.iceServers.length).toBeGreaterThan(0);

    // Listing must never leak raw token or token_hash.
    const listed = await t.as("anna").get(`/api/visits/${visitId}/remote-sessions`);
    expect(listed.status).toBe(200);
    expect(listed.body.sessions).toHaveLength(1);
    expect(listed.body.sessions[0].sessionId).toBe(created.body.sessionId);
    expect(listed.body.sessions[0].token).toBeUndefined();
    expect(listed.body.sessions[0].tokenHash).toBeUndefined();

    // Public guest info returns safe client context and no-leak headers.
    const info = await t.anon.get(`/public/remote/${created.body.token}/info`);
    expect(info.status).toBe(200);
    expect(info.headers["cache-control"]).toBe("no-store");
    expect(info.headers["referrer-policy"]).toBe("no-referrer");
    expect(info.body.customerName).toBe("Familie Schmidt");
    expect(info.body.siteAddress).toBe("Lindenallee 18, 10117 Berlin");
    expect(info.body.consultantName).toBe("Anna");
    expect(info.body.projectTags).toEqual(["PV", "Heat Pump"]);
    expect(info.body.remainingPhotos).toBe(10);
    // Must not expose internal visit metadata like private phone/checklist answers.
    expect(info.body.customerPhone).toBeUndefined();
    expect(info.body.checklist).toBeUndefined();

    // Unknown token -> 404.
    expect((await t.anon.get("/public/remote/unknown-token-123456/info")).status).toBe(404);

    // Revoking ends the call and blocks subsequent guest access with 410.
    const revoked = await request(t.app)
      .delete(`/api/visits/${visitId}/remote-sessions/${created.body.sessionId}`)
      .set("x-user-id", "anna");
    expect(revoked.status).toBe(200);
    expect(revoked.body.revoked).toBe(true);

    const afterRevoke = await t.anon.get(`/public/remote/${created.body.token}/info`);
    expect(afterRevoke.status).toBe(410);
    expect(afterRevoke.body.error.code).toBe("session_revoked");
  });

  it("rolls back remote session if optional Vonage SMS invite fails", async () => {
    const db = await createDb();
    try {
      const app = createApp(db, {
        integrations: {
          vonage: {
            apiKey: "test-key",
            apiSecret: "test-secret",
            fromNumber: "Reonic",
            fetchImpl: async () =>
              new Response(JSON.stringify({ messages: [{ status: "2", "error-text": "Rejected" }] }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
          },
        },
      });
      const v = await request(app).post("/api/visits").set("x-user-id", "anna").send({ customerName: "SMS Test" });
      const res = await request(app)
        .post(`/api/visits/${v.body.visitId}/remote-sessions`)
        .set("x-user-id", "anna")
        .send({ toPhoneNumber: "+491701234567" });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("sms_failed");

      const list = await request(app)
        .get(`/api/visits/${v.body.visitId}/remote-sessions`)
        .set("x-user-id", "anna");
      expect(list.body.sessions).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it("streams live WebRTC signaling, prompts, fallback frames, and homeowner photo snaps into the live checklist", async () => {
    const visitRes = await t.as("anna").post("/api/visits", {
      customerName: "Familie Weber",
      siteAddress: "Sonnenweg 7, 10435 Berlin",
      projectTags: ["PV", "Battery"],
    });
    const visitId = visitRes.body.visitId as string;

    const sessionRes = await t.as("anna").post(`/api/visits/${visitId}/remote-sessions`, {
      maxPhotos: 2,
    });
    expect(sessionRes.status).toBe(201);
    const { sessionId, token } = sessionRes.body as { sessionId: string; token: string };

    // Spin up ephemeral HTTP server to test real SSE streams (host, guest, AND live /onsite/ visit events).
    const server = http.createServer(t.app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const hostSse = openSseCollector(`${baseUrl}/api/remote-sessions/${sessionId}/events`, {
      "x-user-id": "anna",
    });
    const guestSse = openSseCollector(`${baseUrl}/public/remote/${token}/events`);
    const visitSse = openSseCollector(`${baseUrl}/api/visits/${visitId}/events`, {
      "x-user-id": "anna",
    });

    try {
      await Promise.all([
        hostSse.waitFor((e) => e.event === "session"),
        guestSse.waitFor((e) => e.event === "session"),
        visitSse.waitFor((e) => e.event === "snapshot"),
      ]);

      // 1. Guest joins -> status becomes connected, host receives guest_joined signal live.
      const joinSig = await t.anon.post(`/public/remote/${token}/signal`).send({
        kind: "guest_joined",
        payload: { label: "iPhone Rear Camera", hasVideo: true, hasAudio: true },
      });
      expect(joinSig.status).toBe(202);

      const hostSawJoin = await hostSse.waitFor(
        (e) => e.event === "signal" && (e.data as { kind?: string }).kind === "guest_joined",
      );
      expect((hostSawJoin.data as { sender: string }).sender).toBe("guest");

      // 2. Host sends WebRTC offer + guided shot prompt -> guest receives both live via SSE.
      const offerSig = await t.as("anna").post(`/api/remote-sessions/${sessionId}/signal`, {
        kind: "offer",
        payload: { sdp: "v=0\r\nmock-offer", type: "offer" },
      });
      expect(offerSig.status).toBe(202);

      const promptSig = await t.as("anna").post(`/api/remote-sessions/${sessionId}/signal`, {
        kind: "prompt",
        payload: {
          text: "Please open the meter cabinet door and snap a photo",
          targetItemId: METER_PHOTOS,
          targetPartId: METER_SLOT,
        },
      });
      expect(promptSig.status).toBe(202);

      await guestSse.waitFor((e) => e.event === "signal" && (e.data as { kind?: string }).kind === "offer");
      await guestSse.waitFor((e) => e.event === "signal" && (e.data as { kind?: string }).kind === "prompt");

      // Public info reflects the active consultant prompt and connected status.
      const updatedInfo = await t.anon.get(`/public/remote/${token}/info`);
      expect(updatedInfo.body.status).toBe("connected");
      expect(updatedInfo.body.activePrompt).toBe("Please open the meter cabinet door and snap a photo");
      expect(updatedInfo.body.activeTargetItemId).toBe(METER_PHOTOS);

      // 3. Guest sends fallback video frame relay -> host receives `event: frame` live.
      const tinyJpegDataUrl = `data:image/jpeg;base64,${sharpJpeg.toString("base64")}`;
      const frameRes = await t.anon.post(`/public/remote/${token}/frame`).send({
        dataUrl: tinyJpegDataUrl,
        width: 128,
        height: 128,
        facingMode: "environment",
      });
      expect(frameRes.status).toBe(204);
      const hostFrame = await hostSse.waitFor((e) => e.event === "frame");
      expect((hostFrame.data as { dataUrl: string }).dataUrl).toBe(tinyJpegDataUrl);

      // 4. Reject spoofed non-JPEG magic bytes on homeowner photo snap.
      const spoofed = await t.anon
        .post(`/public/remote/${token}/photos`)
        .attach("photo", Buffer.from("not-a-real-jpeg"), { filename: "fake.jpg", contentType: "image/jpeg" });
      expect(spoofed.status).toBe(400);

      // 5. Homeowner pushes phone shutter button -> snaps crisp meter photo -> live webapp + host SSE notified!
      const snap1 = await t.anon
        .post(`/public/remote/${token}/photos`)
        .field("caption", "Open meter cabinet")
        .field("targetItemId", METER_PHOTOS)
        .field("targetPartId", METER_SLOT)
        .attach("photo", sharpJpeg, { filename: "meter_snap.jpg", contentType: "image/jpeg" });
      expect(snap1.status).toBe(202);
      expect(snap1.body.ok).toBe(true);
      expect(snap1.body.photos).toHaveLength(1);
      expect(snap1.body.photos[0].filename).toBe("meter_snap.jpg");
      expect(snap1.body.photos[0].quickCheck.ok).toBe(true);
      expect(snap1.body.photosUploaded).toBe(1);
      expect(snap1.body.remainingPhotos).toBe(1);

      // Host videocall SSE gets `photo_snapped` system signal.
      const hostPhotoSig = await hostSse.waitFor(
        (e) => e.event === "signal" && (e.data as { kind?: string }).kind === "photo_snapped",
      );
      expect((hostPhotoSig.data as { sender: string }).sender).toBe("system");

      // Embedded live /onsite/ webapp SSE receives updated visit snapshot with the pending photo!
      await visitSse.waitFor((e) => {
        if (e.event !== "snapshot") return false;
        const snap = e.data as { pendingPhotos?: Array<{ filename: string }> };
        return Boolean(snap.pendingPhotos?.some((p) => p.filename === "meter_snap.jpg"));
      });

      // 6. Second snap with identical filename disambiguates cleanly AND flags dark photo in quickCheck!
      const snap2 = await t.anon
        .post(`/public/remote/${token}/photos`)
        .attach("photo", darkJpeg, { filename: "meter_snap.jpg", contentType: "image/jpeg" });
      expect(snap2.status).toBe(202);
      expect(snap2.body.photos[0].filename).toBe("meter_snap-2.jpg");
      expect(snap2.body.photos[0].quickCheck.ok).toBe(false);
      expect(snap2.body.photos[0].quickCheck.problems).toContain("too_dark");
      expect(snap2.body.remainingPhotos).toBe(0);

      // 7. Third snap exceeds maxPhotos=2 -> 409 quota_exceeded.
      const snap3 = await t.anon
        .post(`/public/remote/${token}/photos`)
        .attach("photo", sharpJpeg, { filename: "extra.jpg", contentType: "image/jpeg" });
      expect(snap3.status).toBe(409);
      expect(snap3.body.error.code).toBe("quota_exceeded");

      // 8. Drain background AI worker jobs -> checklist item & outdated meter cabinet hazard populate live!
      const processed = await drain({ db: t.db, handlers, pipeline: fakePipeline });
      expect(processed).toBeGreaterThanOrEqual(2);

      const liveAfter = await t.as("anna").get(`/api/visits/${visitId}/live`);
      expect(liveAfter.status).toBe(200);
      expect(liveAfter.body.visit.photos["meter_snap.jpg"]).toBeTruthy();
      expect(liveAfter.body.visit.items[REPLACEMENT]?.value).toBe(REPLACEMENT_YES);
      expect(
        liveAfter.body.visit.flags.some((f: { code?: string; title?: string }) =>
          String(f.title ?? "").toLowerCase().includes("meter") || String(f.code ?? "").includes("meter"),
        ),
      ).toBe(true);
    } finally {
      hostSse.close();
      guestSse.close();
      visitSse.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("filters host self-signals, supports ?after=latest with latestSeq, keeps host hangup reusable, and exposes iceServers on list", async () => {
    const visitRes = await t.as("anna").post("/api/visits", {
      customerName: "Familie Klein",
      siteAddress: "Bergstraße 4, 80331 München",
    });
    expect(visitRes.status).toBe(201);
    const visitId = visitRes.body.visitId as string;

    const sessionRes = await t.as("anna").post(`/api/visits/${visitId}/remote-sessions`, {
      maxPhotos: 5,
    });
    expect(sessionRes.status).toBe(201);
    const { sessionId, token } = sessionRes.body as { sessionId: string; token: string };

    // GET /api/visits/:id/remote-sessions exposes iceServers alongside sessions.
    const listed = await t.as("anna").get(`/api/visits/${visitId}/remote-sessions`);
    expect(listed.status).toBe(200);
    expect(listed.body.visitId).toBe(visitId);
    expect(Array.isArray(listed.body.iceServers)).toBe(true);
    expect(listed.body.iceServers.length).toBeGreaterThan(0);
    expect(listed.body.sessions).toHaveLength(1);

    // Seed historical signals before opening SSE streams: guest joins, host sends ICE, guest sends ICE, host hangs up.
    const s1 = await t.anon.post(`/public/remote/${token}/signal`).send({ kind: "guest_joined", payload: {} });
    const s2 = await t.as("anna").post(`/api/remote-sessions/${sessionId}/signal`, {
      kind: "ice",
      payload: { candidate: "host-cand-1" },
    });
    const s3 = await t.anon.post(`/public/remote/${token}/signal`).send({
      kind: "ice",
      payload: { candidate: "guest-cand-1" },
    });
    const s4 = await t.as("anna").post(`/api/remote-sessions/${sessionId}/signal`, {
      kind: "hangup",
      payload: { reason: "consultant_paused" },
    });
    expect([s1.status, s2.status, s3.status, s4.status]).toEqual([202, 202, 202, 202]);
    const seededMaxSeq = s4.body.seq as number;

    // Host hangup transitions status back to 'waiting' (not 'ended'), keeping the join link active and reusable.
    const infoAfterHangup = await t.anon.get(`/public/remote/${token}/info`);
    expect(infoAfterHangup.status).toBe(200);
    expect(infoAfterHangup.body.status).toBe("waiting");
    const hostAfterHangup = await t.as("anna").get(`/api/remote-sessions/${sessionId}`);
    expect(hostAfterHangup.status).toBe(200);
    expect(hostAfterHangup.body.status).toBe("waiting");

    const server = http.createServer(t.app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Default replay on Host SSE includes latestSeq and replays only non-host signals.
    const hostReplaySse = openSseCollector(`${baseUrl}/api/remote-sessions/${sessionId}/events`, {
      "x-user-id": "anna",
    });
    // 2. ?after=latest on both Host SSE and Guest SSE skips historical replay and reports latestSeq.
    const hostLatestSse = openSseCollector(`${baseUrl}/api/remote-sessions/${sessionId}/events?after=latest`, {
      "x-user-id": "anna",
    });
    const guestLatestSse = openSseCollector(`${baseUrl}/public/remote/${token}/events?after=latest`);
    // 3. Default replay on Guest SSE includes latestSeq and replays only non-guest signals.
    const guestReplaySse = openSseCollector(`${baseUrl}/public/remote/${token}/events`);

    try {
      const [hostReplaySession, hostLatestSession, guestLatestSession, guestReplaySession] = await Promise.all([
        hostReplaySse.waitFor((e) => e.event === "session"),
        hostLatestSse.waitFor((e) => e.event === "session"),
        guestLatestSse.waitFor((e) => e.event === "session"),
        guestReplaySse.waitFor((e) => e.event === "session"),
      ]);

      expect((hostReplaySession.data as { latestSeq?: number }).latestSeq).toBe(seededMaxSeq);
      expect((hostLatestSession.data as { latestSeq?: number }).latestSeq).toBe(seededMaxSeq);
      expect((guestLatestSession.data as { latestSeq?: number }).latestSeq).toBe(seededMaxSeq);
      expect((guestReplaySession.data as { latestSeq?: number }).latestSeq).toBe(seededMaxSeq);

      // Replay streams get historical signals from the other side only.
      await hostReplaySse.waitFor((e) => e.event === "signal" && (e.data as { seq?: number }).seq === s3.body.seq);
      await guestReplaySse.waitFor((e) => e.event === "signal" && (e.data as { seq?: number }).seq === s4.body.seq);
      const hostReplayedSignals = hostReplaySse.events
        .filter((e) => e.event === "signal")
        .map((e) => e.data as { seq: number; sender: string });
      expect(hostReplayedSignals.every((s) => s.sender !== "host")).toBe(true);
      expect(hostReplayedSignals.map((s) => s.seq)).toEqual([s1.body.seq, s3.body.seq]);

      // Send live host signal + live guest signal after ?after=latest streams connected.
      const s5Host = await t.as("anna").post(`/api/remote-sessions/${sessionId}/signal`, {
        kind: "ice",
        payload: { candidate: "host-cand-live" },
      });
      const s6Guest = await t.anon.post(`/public/remote/${token}/signal`).send({
        kind: "guest_joined",
        payload: { label: "Rejoined Phone" },
      });
      expect(s5Host.status).toBe(202);
      expect(s6Guest.status).toBe(202);

      // Host ?after=latest receives ONLY s6Guest (no historical signals, no s5Host self-echo).
      await hostLatestSse.waitFor((e) => e.event === "signal" && (e.data as { seq?: number }).seq === s6Guest.body.seq);
      const hostLatestSignals = hostLatestSse.events
        .filter((e) => e.event === "signal")
        .map((e) => e.data as { seq: number; sender: string });
      expect(hostLatestSignals).toHaveLength(1);
      expect(hostLatestSignals[0]!.seq).toBe(s6Guest.body.seq);
      expect(hostLatestSignals[0]!.sender).toBe("guest");

      // Host replay stream also must NOT receive s5Host self-echo.
      await hostReplaySse.waitFor((e) => e.event === "signal" && (e.data as { seq?: number }).seq === s6Guest.body.seq);
      expect(
        hostReplaySse.events
          .filter((e) => e.event === "signal")
          .some((e) => (e.data as { sender?: string }).sender === "host"),
      ).toBe(false);

      // Guest ?after=latest receives ONLY s5Host (no historical signals, no s6Guest self-echo).
      await guestLatestSse.waitFor((e) => e.event === "signal" && (e.data as { seq?: number }).seq === s5Host.body.seq);
      const guestLatestSignals = guestLatestSse.events
        .filter((e) => e.event === "signal")
        .map((e) => e.data as { seq: number; sender: string });
      expect(guestLatestSignals).toHaveLength(1);
      expect(guestLatestSignals[0]!.seq).toBe(s5Host.body.seq);
      expect(guestLatestSignals[0]!.sender).toBe("host");
    } finally {
      hostReplaySse.close();
      hostLatestSse.close();
      guestLatestSse.close();
      guestReplaySse.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
