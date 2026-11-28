/**
 * Pure client-side synchronization state for a live visit.
 * Guarantees that:
 * - Responses for inactive visits are always discarded.
 * - A poll started before or during an in-flight write can never overwrite or block a successful Save.
 * - Draft edits typed while a Save is pending are never cleared by that Save's response.
 */
export function createVisitSyncState() {
  let activeVisitId = null;
  let latestVisit = null;
  let latestPhotos = [];
  const draftValues = new Map();
  const draftRevisions = new Map();

  let pollSeq = 0;
  let lastAppliedPollSeq = 0;
  let writeSeq = 0;
  let lastAppliedWriteSeq = 0;
  let writeEpoch = 0;
  let inFlightWrites = 0;

  return {
    get activeVisitId() {
      return activeVisitId;
    },
    get latestVisit() {
      return latestVisit;
    },
    get latestPhotos() {
      return latestPhotos;
    },
    get draftValues() {
      return draftValues;
    },
    get inFlightWrites() {
      return inFlightWrites;
    },

    switchVisit(visitId) {
      activeVisitId = visitId || null;
      latestVisit = null;
      latestPhotos = [];
      draftValues.clear();
      draftRevisions.clear();
      lastAppliedPollSeq = ++pollSeq;
      lastAppliedWriteSeq = ++writeSeq;
      writeEpoch += 1;
      inFlightWrites = 0;
    },

    setDraft(itemId, value) {
      draftValues.set(itemId, value);
      const nextRev = (draftRevisions.get(itemId) || 0) + 1;
      draftRevisions.set(itemId, nextRev);
      return nextRev;
    },

    beginPoll() {
      return {
        visitId: activeVisitId,
        pollSeq: ++pollSeq,
        startWriteEpoch: writeEpoch,
        startedDuringWrite: inFlightWrites > 0,
      };
    },

    applyPollResult(token, visit, photos) {
      if (!token || !token.visitId || token.visitId !== activeVisitId) return false;
      if (token.pollSeq < lastAppliedPollSeq) return false;
      // Never let a poll that overlapped with a write overwrite state or advance pollSeq past a pending Save.
      if (token.startedDuringWrite || token.startWriteEpoch !== writeEpoch || inFlightWrites > 0) {
        return false;
      }
      lastAppliedPollSeq = token.pollSeq;
      latestVisit = visit;
      latestPhotos = photos || [];
      return true;
    },

    beginWrite(itemId) {
      inFlightWrites += 1;
      return {
        visitId: activeVisitId,
        itemId,
        writeSeq: ++writeSeq,
        submittedRev: draftRevisions.get(itemId) || 0,
      };
    },

    finishWriteError(token) {
      if (!token || token.visitId !== activeVisitId) return;
      inFlightWrites = Math.max(0, inFlightWrites - 1);
    },

    applyWriteResult(token, updatedVisit) {
      if (!token || !token.visitId || token.visitId !== activeVisitId) return false;
      inFlightWrites = Math.max(0, inFlightWrites - 1);
      if (token.writeSeq < lastAppliedWriteSeq) return false;
      lastAppliedWriteSeq = token.writeSeq;
      writeEpoch += 1;
      lastAppliedPollSeq = ++pollSeq;
      latestVisit = updatedVisit;
      if ((draftRevisions.get(token.itemId) || 0) === token.submittedRev) {
        draftValues.delete(token.itemId);
      }
      return true;
    },
  };
}
