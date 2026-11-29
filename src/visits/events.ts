import { EventEmitter } from "node:events";

export type VisitEventKind =
  | "snapshot"
  | "photo_uploaded"
  | "photo_deleted"
  | "transcript_updated"
  | "voice_note_added"
  | "message_added"
  | "item_overridden"
  | "flag_updated"
  | "signed"
  | "metadata_updated"
  | "job_completed"
  | "job_failed";

export interface VisitEvent {
  kind: VisitEventKind;
  visitId: string;
  at: string;
  detail?: Record<string, unknown>;
}

const bus = new EventEmitter();
bus.setMaxListeners(200);

const channel = (visitId: string) => `visit:${visitId}`;

export function emitVisitUpdated(
  visitId: string,
  kind: VisitEventKind,
  detail?: Record<string, unknown>,
): void {
  const ev: VisitEvent = {
    kind,
    visitId,
    at: new Date().toISOString(),
    ...(detail ? { detail } : {}),
  };
  bus.emit(channel(visitId), ev);
}

export function subscribeVisit(
  visitId: string,
  listener: (ev: VisitEvent) => void,
): () => void {
  const key = channel(visitId);
  bus.on(key, listener);
  return () => {
    bus.off(key, listener);
  };
}
