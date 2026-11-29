import { EventEmitter } from "node:events";

export interface RemoteSignalEvent {
  seq: number;
  sessionId: string;
  sender: "host" | "guest" | "system";
  kind: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface RemoteFrameEvent {
  sessionId: string;
  dataUrl: string;
  width?: number;
  height?: number;
  facingMode?: string;
  ts: number;
}

const MAX_CACHED_FRAMES = 100;
const FRAME_TTL_MS = 30_000;

const bus = new EventEmitter();
bus.setMaxListeners(300);

const latestFrames = new Map<string, { frame: RemoteFrameEvent; storedAt: number }>();

const signalChannel = (sessionId: string) => `remote:signal:${sessionId}`;
const frameChannel = (sessionId: string) => `remote:frame:${sessionId}`;

function pruneExpiredFrames(now: number): void {
  for (const [key, entry] of latestFrames) {
    if (now - entry.storedAt > FRAME_TTL_MS) {
      latestFrames.delete(key);
    }
  }
}

export function emitRemoteSignal(sessionId: string, ev: RemoteSignalEvent): void {
  bus.emit(signalChannel(sessionId), ev);
}

export function subscribeRemoteSignals(
  sessionId: string,
  listener: (ev: RemoteSignalEvent) => void,
): () => void {
  const key = signalChannel(sessionId);
  bus.on(key, listener);
  return () => {
    bus.off(key, listener);
  };
}

export function emitRemoteFrame(sessionId: string, frame: RemoteFrameEvent): void {
  const now = Date.now();
  pruneExpiredFrames(now);
  latestFrames.delete(sessionId);
  while (latestFrames.size >= MAX_CACHED_FRAMES) {
    const oldestKey = latestFrames.keys().next().value;
    if (oldestKey === undefined) break;
    latestFrames.delete(oldestKey);
  }
  latestFrames.set(sessionId, { frame, storedAt: now });
  bus.emit(frameChannel(sessionId), frame);
}

export function subscribeRemoteFrames(
  sessionId: string,
  listener: (frame: RemoteFrameEvent) => void,
): () => void {
  const key = frameChannel(sessionId);
  bus.on(key, listener);
  return () => {
    bus.off(key, listener);
  };
}

export function getLatestRemoteFrame(sessionId: string): RemoteFrameEvent | null {
  const entry = latestFrames.get(sessionId);
  if (!entry) return null;
  if (Date.now() - entry.storedAt > FRAME_TTL_MS) {
    latestFrames.delete(sessionId);
    return null;
  }
  return entry.frame;
}
