import { z } from "zod";

export const VisitId = z.uuid();

/** Reonic meeting transcript format (fixtures/reonic/transcripts). */
export const SegmentSchema = z.object({
  timeSeconds: z.number().min(0),
  speaker: z.string().min(1).max(100),
  text: z.string().max(4000),
});
export const MAX_SEGMENTS = 5000;
export const TranscriptSchema = z.object({
  meetingName: z.string().max(200).optional(),
  segments: z.array(SegmentSchema).min(1).max(MAX_SEGMENTS),
});

/** Live replay: a chunk of segments appended to the stored transcript. `final` marks the last chunk. */
export const SegmentsChunkSchema = z.object({
  meetingName: z.string().max(200).optional(),
  segments: z.array(SegmentSchema).min(1).max(MAX_SEGMENTS),
  final: z.boolean().optional(),
});
export type Transcript = z.infer<typeof TranscriptSchema>;
