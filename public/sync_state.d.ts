export interface PollToken {
  visitId: string | null;
  pollSeq: number;
  startWriteEpoch: number;
  startedDuringWrite: boolean;
}

export interface WriteToken {
  visitId: string | null;
  itemId: string;
  writeSeq: number;
  submittedRev: number;
}

export interface VisitSyncState {
  readonly activeVisitId: string | null;
  readonly latestVisit: unknown;
  readonly latestPhotos: unknown[];
  readonly draftValues: Map<string, string>;
  readonly inFlightWrites: number;
  switchVisit(visitId: string | null): void;
  setDraft(itemId: string, value: string): number;
  beginPoll(): PollToken;
  applyPollResult(token: PollToken, visit: unknown, photos: unknown[]): boolean;
  beginWrite(itemId: string): WriteToken;
  finishWriteError(token: WriteToken): void;
  applyWriteResult(token: WriteToken, updatedVisit: unknown): boolean;
}

export function createVisitSyncState(): VisitSyncState;
