import { z } from "zod";

export const VisitId = z.uuid();

/** Reonic meeting transcript format (fixtures/reonic/transcripts). */
export const TranscriptSchema = z.object({
  meetingName: z.string().max(200).optional(),
  segments: z.array(z.object({
    timeSeconds: z.number().min(0),
    speaker: z.string().min(1).max(100),
    text: z.string().max(4000),
  })).min(1).max(5000),
});
export type Transcript = z.infer<typeof TranscriptSchema>;
