import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { SiteVisitCopilotResponseSchema } from "../shared/contract.schema.js";
import { env } from "../src/env.js";
import { wrapPcmAsWav } from "../src/integrations/gradium.js";
import { handlers } from "../src/jobs/handlers.js";
import { realPipeline, type Pipeline } from "../src/jobs/pipeline.js";
import { enqueue } from "../src/jobs/queue.js";
import { drain } from "../src/jobs/runner.js";
import { FakeLlmClient, type ExtractedFact } from "../src/pipeline/llm_client.js";
import { exampleChecklist } from "../src/visits/checklist.js";
import { EXTRACT_MESSAGE, EXTRACT_TRANSCRIPT } from "../src/visits/jobs.js";
import { setup } from "./helpers.js";

const condChecklist = JSON.parse(
  readFileSync(path.resolve("fixtures/synthetic_checklists/conditional_pv_hp_checklist.json"), "utf8"),
) as Record<string, unknown>;

const visit09Transcript = JSON.parse(
  readFileSync(path.resolve("fixtures/synthetic_visits/visit_09_multisource_exposure_edge_cases/transcript.json"), "utf8"),
);
const visit09VoiceNote = JSON.parse(
  readFileSync(path.resolve("fixtures/synthetic_visits/visit_09_multisource_exposure_edge_cases/voice_note.json"), "utf8"),
);
const visit09FollowUpEmail = JSON.parse(
  readFileSync(path.resolve("fixtures/synthetic_visits/visit_09_multisource_exposure_edge_cases/follow_up_email.json"), "utf8"),
);

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

function findItemKey(prompt: string, titleSubstring: string): string {
  const escaped = titleSubstring.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = prompt.match(new RegExp(`- (I\\d{2}) \\[[^\\]]*\\] \\([^)]+\\) [^\\n]*${escaped}`, "i"));
  if (!match?.[1]) throw new Error(`Item key not found in prompt for "${titleSubstring}"`);
  return match[1];
}

function findSlotKey(prompt: string, titleSubstring: string): string {
  const escaped = titleSubstring.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = prompt.match(new RegExp(`- (S\\d{2}): [^\\n]*${escaped}`, "i"));
  if (!match?.[1]) throw new Error(`Slot key not found in prompt for "${titleSubstring}"`);
  return match[1];
}

// IDs from fixtures/reonic/checklist/checklist.example.en.json
const SYSTEM_SIZE = "6c27d96c-a094-4a04-a792-66b929c22029"; // Radio "Desired system size in kWp"
const SIZE_10_15 = exampleChecklist.byId.get(SYSTEM_SIZE)!.parts.find((p) => /10-15/.test(p.label))!.id;
const REPLACEMENT = "9e18fc3f-02f8-4064-bc94-9179ee9393de"; // Radio "Meter cabinet replacement"
const REPLACEMENT_NO = exampleChecklist.byId.get(REPLACEMENT)!.parts.find((p) => /^no$/i.test(p.label))!.id;
const REPLACEMENT_YES = exampleChecklist.byId.get(REPLACEMENT)!.parts.find((p) => /^yes$/i.test(p.label))!.id;
const DOB = "04111cdb-40ae-4417-a193-33ded8e28e7d"; // Freetext "Customer's date of birth"
const METER_NUMBER = "02312763-1094-45f4-89a8-7df62a843f2e"; // Freetext "Meter number"
const METER_LOCATION = "28e68255-1c6f-4cec-93a1-f13444060f26"; // Freetext "Meter location"
const CONTROL_BOX = "f44ea8c2-194d-4f0a-acb8-e9c93513b6d4"; // Radio "Connection to the control box"
const CONTROL_EEBUS = "a2bdbdd8-31aa-43d3-9d95-1c9412c535f2";
const NARROWEST_PASSAGE = "4de79312-09c1-4786-af04-56ff91d32a12"; // Freetext "Narrowest and lowest passage"

let t: Awaited<ReturnType<typeof setup>>;
let wss: WebSocketServer;
let wsAsrUrl: string;
const origGradiumKey = env.GRADIUM_API_KEY;
const origGradiumSttUrl = env.GRADIUM_STT_URL;

beforeAll(async () => {
  t = await setup();
  await rm(env.UPLOAD_DIR, { recursive: true, force: true });

  wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", resolve));
  const port = (wss.address() as AddressInfo).port;
  wsAsrUrl = `ws://127.0.0.1:${port}/asr`;

  wss.on("connection", (socket) => {
    socket.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as { type?: string };
      if (msg.type === "end_of_stream") {
        socket.send(
          JSON.stringify({
            type: "text",
            start_s: 1.5,
            text: "Old meter cabinet with screw fuses definitely needs replacement.",
          }),
        );
        socket.send(JSON.stringify({ type: "end_of_stream" }));
      }
    });
  });
});

afterAll(async () => {
  env.GRADIUM_API_KEY = origGradiumKey;
  env.GRADIUM_STT_URL = origGradiumSttUrl;
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  await t.db.close();
  await rm(env.UPLOAD_DIR, { recursive: true, force: true });
});

beforeEach(async () => {
  env.GRADIUM_API_KEY = origGradiumKey;
  env.GRADIUM_STT_URL = origGradiumSttUrl;
  await t.db.query("DELETE FROM visits");
  await t.db.query("DELETE FROM jobs");
});

describe("custom checklists in live worker mode (realPipeline + rawChecklist)", () => {
  it("forwards rawChecklist to parseTranscript and analyzePhoto for visit_08 conditional_pv_hp_checklist", async () => {
    const created = await t.as("anna").post("/api/visits", {
      checklistType: "h360Offer",
      checklist: condChecklist,
    });
    expect(created.status).toBe(201);
    const visitId = created.body.visitId as string;

    // Custom checklist item/part IDs from conditional_pv_hp_checklist.json
    const SCOPE = "c1000000-0000-4000-8000-000000000002";
    const SOLAR_PV = "p1000000-0000-4000-8000-000000000001";
    const ROOF_TYPE = "c2000000-0000-4000-8000-000000000001";
    const FLAT_ROOF = "p2000000-0000-4000-8000-000000000002";
    const TILE_PROFILE = "c2000000-0000-4000-8000-000000000002";
    const CABINET_PHOTO = "c2000000-0000-4000-8000-000000000004";
    const CABINET_SLOT = "p2000000-0000-4000-8000-000000000006";
    const CABINET_REPLACE = "c2000000-0000-4000-8000-000000000005";
    const CABINET_NO = "p2000000-0000-4000-8000-000000000008";
    const HP_PASSAGE = "c3000000-0000-4000-8000-000000000002";

    await t.as("anna").post(`/api/visits/${visitId}/transcript`, {
      meetingName: "Visit 08 Custom Conditional PV",
      segments: [
        {
          timeSeconds: 5,
          speaker: "Speaker 1",
          text: "We only want Solar PV on our flat gravel roof, no heat pump.",
        },
      ],
    });

    const uploadRes = await request(t.app)
      .post(`/api/visits/${visitId}/photos`)
      .set("x-user-id", "anna")
      .attach("photos", jpeg, { filename: "cabinet_open.jpg", contentType: "image/jpeg" });
    expect(uploadRes.status).toBe(202);

    const seenPrompts: string[] = [];
    const fakeLlm = new FakeLlmClient((prompt) => {
      seenPrompts.push(prompt);
      if (prompt.includes("Numbered Transcript:")) {
        return {
          speakerRoles: [{ speaker: "Speaker 1", role: "homeowner" }],
          facts: [
            {
              itemKey: findItemKey(prompt, "Which systems is the customer requesting?"),
              optionKeys: ["O1"], // Solar PV
              segmentIndex: 0,
              quote: "only want Solar PV",
              confidence: 0.95,
            },
            {
              itemKey: findItemKey(prompt, "Roof type"),
              optionKeys: ["O2"], // Flat roof (gravel / membrane)
              segmentIndex: 0,
              quote: "flat gravel roof",
              confidence: 0.92,
            },
          ],
        };
      }
      // Photo triage prompt: verify custom slots and custom visuallyObservable items were extracted
      const slotKey = findSlotKey(prompt, "Meter cabinet open");
      const replaceItemKey = findItemKey(prompt, "Meter cabinet replacement required?");
      return {
        slotKeys: [slotKey],
        detectedCategory: "meter_cabinet",
        qualityOk: true,
        qualityIssues: [],
        caption: "Modern 2021 meter cabinet with SLS and spare field.",
        observations: ["Modern Hager cabinet"],
        ocrReadings: [],
        itemFacts: [
          {
            itemKey: replaceItemKey,
            optionKeys: ["O2"], // No
            confidence: 0.9,
          },
        ],
        hazardsDetected: [],
        confidence: 0.94,
      };
    });

    expect(await drain({ db: t.db, handlers, pipeline: realPipeline(fakeLlm) })).toBe(2);
    expect(seenPrompts).toHaveLength(2);

    const res = await t.as("anna").get(`/api/visits/${visitId}`);
    expect(res.status).toBe(200);
    SiteVisitCopilotResponseSchema.parse(res.body);

    expect(res.body.items[SCOPE]).toMatchObject({ status: "filled", value: [SOLAR_PV] });
    expect(res.body.items[ROOF_TYPE]).toMatchObject({ status: "filled", value: FLAT_ROOF });
    expect(res.body.items[CABINET_PHOTO]).toMatchObject({
      status: "filled",
      value: { [CABINET_SLOT]: ["cabinet_open.jpg"] },
    });
    expect(res.body.items[CABINET_REPLACE]).toMatchObject({
      status: "filled",
      value: CABINET_NO,
      evidence: [{ type: "photo", file: "cabinet_open.jpg" }],
    });
    // Conditionally hidden items stay missing
    expect(res.body.items[TILE_PROFILE]).toMatchObject({ status: "missing", value: null });
    expect(res.body.items[HP_PASSAGE]).toMatchObject({ status: "missing", value: null });
  });
});

describe("multi-source visit ingestion: voice notes", () => {
  it("ingests JSON voice_note.json and multipart WAV upload, producing voice_note EvidenceRef and gradium partnerServicesUsed", async () => {
    // 1. JSON voice_note.json ingestion
    const v1 = (await t.as("anna").post("/api/visits")).body.visitId as string;
    const jsonRes = await t.as("anna").post(`/api/visits/${v1}/voice-notes`, visit09VoiceNote);
    expect(jsonRes.status).toBe(202);
    expect(jsonRes.body).toMatchObject({ visitId: v1 });
    expect(typeof jsonRes.body.voiceNoteId).toBe("string");
    expect(typeof jsonRes.body.jobId).toBe("string");

    const llmForNotes = new FakeLlmClient((prompt) => {
      const replaceKey = findItemKey(prompt, "Meter cabinet replacement");
      if (prompt.includes("definitely no replacement needed")) {
        return {
          speakerRoles: [{ speaker: "Consultant Voice Note", role: "consultant" }],
          facts: [
            {
              itemKey: replaceKey,
              optionKeys: ["O2"], // No
              segmentIndex: 0,
              quote: "meter cabinet is 2018 Hager with spare APZ field, definitely no replacement needed",
              confidence: 0.93,
            },
          ],
        };
      }
      return {
        speakerRoles: [{ speaker: "Consultant Voice Note", role: "consultant" }],
        facts: [
          {
            itemKey: replaceKey,
            optionKeys: ["O1"], // Yes
            segmentIndex: 0,
            quote: "Old meter cabinet with screw fuses definitely needs replacement",
            confidence: 0.91,
          },
        ],
      };
    });

    expect(await drain({ db: t.db, handlers, pipeline: realPipeline(llmForNotes) })).toBe(1);

    const getV1 = await t.as("anna").get(`/api/visits/${v1}`);
    expect(getV1.status).toBe(200);
    SiteVisitCopilotResponseSchema.parse(getV1.body);
    expect(getV1.body.processingStatus).toBe("completed");
    expect(getV1.body.metadata.partnerServicesUsed).toContain("gradium");
    expect(getV1.body.items[REPLACEMENT]).toMatchObject({
      status: "filled",
      value: REPLACEMENT_NO,
      evidence: [
        {
          type: "voice_note",
          file: "consultant_note_weber_01.wav",
          timeSeconds: 0,
          quote: "meter cabinet is 2018 Hager with spare APZ field, definitely no replacement needed",
        },
      ],
    });

    // 2. Multipart WAV upload -> Gradium ASR WebSocket -> realPipeline -> voice_note EvidenceRef
    env.GRADIUM_API_KEY = "gd-test-key";
    env.GRADIUM_STT_URL = wsAsrUrl;

    const v2 = (await t.as("anna").post("/api/visits")).body.visitId as string;
    const wavBytes = wrapPcmAsWav(Buffer.alloc(64));
    const mpRes = await request(t.app)
      .post(`/api/visits/${v2}/voice-notes`)
      .set("x-user-id", "anna")
      .attach("audio", wavBytes, { filename: "field_memo.wav", contentType: "audio/wav" });
    expect(mpRes.status).toBe(202);
    expect(mpRes.body).toMatchObject({ visitId: v2 });

    expect(await drain({ db: t.db, handlers, pipeline: realPipeline(llmForNotes) })).toBe(1);

    const savedNote = await t.db.query<{ transcript_text: string; segments: unknown[] }>(
      "SELECT transcript_text, segments FROM visit_voice_notes WHERE id = $1",
      [mpRes.body.voiceNoteId],
    );
    expect(savedNote.rows[0]?.transcript_text).toContain("screw fuses");
    expect(savedNote.rows[0]?.segments).toHaveLength(1);

    const getV2 = await t.as("anna").get(`/api/visits/${v2}`);
    expect(getV2.status).toBe(200);
    SiteVisitCopilotResponseSchema.parse(getV2.body);
    expect(getV2.body.processingStatus).toBe("completed");
    expect(getV2.body.metadata.partnerServicesUsed).toContain("gradium");
    expect(getV2.body.items[REPLACEMENT]).toMatchObject({
      status: "filled",
      value: REPLACEMENT_YES,
      evidence: [
        {
          type: "voice_note",
          file: "field_memo.wav",
          timeSeconds: 1.5,
          quote: "Old meter cabinet with screw fuses definitely needs replacement",
        },
      ],
    });
  });

  it("finishes cleanly with 0 facts when Gradium is unconfigured for audio-only upload and validates inputs", async () => {
    env.GRADIUM_API_KEY = undefined;
    const visitId = (await t.as("anna").post("/api/visits")).body.visitId as string;

    const mpRes = await request(t.app)
      .post(`/api/visits/${visitId}/voice-notes`)
      .set("x-user-id", "anna")
      .attach("audio", wrapPcmAsWav(Buffer.alloc(32)), { filename: "unconfigured.wav", contentType: "audio/wav" });
    expect(mpRes.status).toBe(202);

    expect(await drain({ db: t.db, handlers })).toBe(1);
    const res = await t.as("anna").get(`/api/visits/${visitId}`);
    expect(res.body.processingStatus).toBe("completed");
    SiteVisitCopilotResponseSchema.parse(res.body);

    expect((await t.as("anna").post("/api/visits/not-a-uuid/voice-notes", visit09VoiceNote)).status).toBe(404);
    expect((await t.as("anna").post("/api/visits/00000000-0000-4000-8000-000000000000/voice-notes", visit09VoiceNote)).status).toBe(404);
    expect((await t.as("anna").post(`/api/visits/${visitId}/voice-notes`, {})).status).toBe(400);
  });
});

describe("multi-source visit ingestion: follow-up messages alongside main transcript", () => {
  it("fills deferred items from visit_09 follow_up_email.json without deleting main transcript facts, and is idempotent on re-runs", async () => {
    const visitId = (await t.as("anna").post("/api/visits")).body.visitId as string;

    const trRes = await t.as("anna").post(`/api/visits/${visitId}/transcript`, visit09Transcript);
    expect(trRes.status).toBe(202);

    const msgRes = await t.as("anna").post(`/api/visits/${visitId}/messages`, visit09FollowUpEmail);
    expect(msgRes.status).toBe(202);
    expect(msgRes.body).toMatchObject({ visitId });
    const messageId = msgRes.body.messageId as string;

    const multiSourcePipeline: Pipeline = {
      models: ["fake-multisource"],
      analyzePhoto: async () => {
        throw new Error("no photos");
      },
      parseTranscript: async ({ transcript }) => {
        const facts: ExtractedFact[] = [];
        // Main transcript segment 1 mentions "10 to 12 kWp"
        const mainSegIdx = transcript.segments.findIndex((s) => s.text.includes("10 to 12 kWp"));
        if (mainSegIdx >= 0) {
          const seg = transcript.segments[mainSegIdx]!;
          facts.push({
            itemId: SYSTEM_SIZE,
            fieldHint: `item:${SYSTEM_SIZE}`,
            value: SIZE_10_15,
            confidence: 0.9,
            source: "transcript",
            evidence: {
              type: "transcript",
              segmentIndex: mainSegIdx,
              timeSeconds: seg.timeSeconds,
              speaker: seg.speaker,
              quote: "roughly 10 to 12 kWp on the main roof",
            },
            evidenceRef: {},
          });
        }

        // Follow-up email segment mentions deferred registration items
        const emailSegIdx = transcript.segments.findIndex((s) => s.text.includes("1ISK0048312790"));
        if (emailSegIdx >= 0) {
          const seg = transcript.segments[emailSegIdx]!;
          const ev = (quote: string) => ({
            type: "transcript" as const,
            segmentIndex: emailSegIdx,
            timeSeconds: seg.timeSeconds,
            speaker: seg.speaker,
            quote,
          });
          facts.push(
            {
              itemId: DOB,
              fieldHint: `item:${DOB}`,
              value: "04.09.1974",
              confidence: 0.96,
              source: "transcript",
              evidence: ev("Account holder date of birth: 04.09.1974"),
              evidenceRef: {},
            },
            {
              itemId: METER_NUMBER,
              fieldHint: `item:${METER_NUMBER}`,
              value: "1ISK0048312790",
              confidence: 0.98,
              source: "transcript",
              evidence: ev("Electricity meter number: 1ISK0048312790"),
              evidenceRef: {},
            },
            {
              itemId: METER_LOCATION,
              fieldHint: `item:${METER_LOCATION}`,
              value: "Basement utility hallway",
              confidence: 0.95,
              source: "transcript",
              evidence: ev("located in basement utility hallway"),
              evidenceRef: {},
            },
            {
              itemId: CONTROL_BOX,
              fieldHint: `item:${CONTROL_BOX}`,
              value: CONTROL_EEBUS,
              confidence: 0.94,
              source: "transcript",
              evidence: ev("Control box preference: EEBUS (digital)"),
              evidenceRef: {},
            },
            {
              itemId: NARROWEST_PASSAGE,
              fieldHint: `item:${NARROWEST_PASSAGE}`,
              value: "88 cm wide x 200 cm high",
              confidence: 0.95,
              source: "transcript",
              evidence: ev("Narrowest basement doorway width: 88 cm wide x 200 cm high"),
              evidenceRef: {},
            },
          );
        }
        return facts;
      },
    };

    expect(await drain({ db: t.db, handlers, pipeline: multiSourcePipeline })).toBe(2);

    const firstGet = await t.as("anna").get(`/api/visits/${visitId}`);
    expect(firstGet.status).toBe(200);
    SiteVisitCopilotResponseSchema.parse(firstGet.body);

    // Main transcript item + all 5 deferred email items are filled
    expect(firstGet.body.items[SYSTEM_SIZE]).toMatchObject({ status: "filled", value: SIZE_10_15 });
    expect(firstGet.body.items[DOB]).toMatchObject({
      status: "filled",
      value: "04.09.1974",
      evidence: [{ type: "transcript", speaker: "sabine.weber@example.de" }],
    });
    expect(firstGet.body.items[METER_NUMBER]).toMatchObject({ status: "filled", value: "1ISK0048312790" });
    expect(firstGet.body.items[METER_LOCATION]).toMatchObject({ status: "filled", value: "Basement utility hallway" });
    expect(firstGet.body.items[CONTROL_BOX]).toMatchObject({ status: "filled", value: CONTROL_EEBUS });
    expect(firstGet.body.items[NARROWEST_PASSAGE]).toMatchObject({ status: "filled", value: "88 cm wide x 200 cm high" });

    const countBefore = (await t.db.query<{ n: number }>("SELECT count(*)::int AS n FROM facts WHERE visit_id = $1", [visitId])).rows[0]!.n;
    expect(countBefore).toBe(6);

    // Re-running EXTRACT_TRANSCRIPT must preserve message_id facts!
    await enqueue(t.db, EXTRACT_TRANSCRIPT, { visitId, version: 1 }, { visitId });
    expect(await drain({ db: t.db, handlers, pipeline: multiSourcePipeline })).toBe(1);
    const countAfterTranscriptRerun = (
      await t.db.query<{ n: number }>("SELECT count(*)::int AS n FROM facts WHERE visit_id = $1", [visitId])
    ).rows[0]!.n;
    expect(countAfterTranscriptRerun).toBe(6);

    // Re-running EXTRACT_MESSAGE must be idempotent (no duplicates) and preserve main transcript facts!
    await enqueue(t.db, EXTRACT_MESSAGE, { messageId }, { visitId });
    expect(await drain({ db: t.db, handlers, pipeline: multiSourcePipeline })).toBe(1);
    const countAfterMessageRerun = (
      await t.db.query<{ n: number }>("SELECT count(*)::int AS n FROM facts WHERE visit_id = $1", [visitId])
    ).rows[0]!.n;
    expect(countAfterMessageRerun).toBe(6);

    const afterReruns = await t.as("anna").get(`/api/visits/${visitId}`);
    SiteVisitCopilotResponseSchema.parse(afterReruns.body);
    expect(afterReruns.body.items[SYSTEM_SIZE]).toMatchObject({ status: "filled", value: SIZE_10_15 });
    expect(afterReruns.body.items[METER_NUMBER]).toMatchObject({ status: "filled", value: "1ISK0048312790" });

    // Input validation checks
    expect((await t.as("anna").post("/api/visits/not-a-uuid/messages", { text: "hi" })).status).toBe(404);
    expect((await t.as("anna").post("/api/visits/00000000-0000-4000-8000-000000000000/messages", { text: "hi" })).status).toBe(404);
    expect((await t.as("anna").post(`/api/visits/${visitId}/messages`, { body: "   " })).status).toBe(400);
    expect((await t.as("anna").post(`/api/visits/${visitId}/messages`, { text: "x".repeat(20_001) })).status).toBe(400);
  });
});
