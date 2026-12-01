export interface HoursDraft {
  rawNormal: string;
  rawDifficult: string;
  rawVeryDifficult: string;
}

/** "" is a blank (stays blank - never zero). */
export const hoursToSend = (draft: HoursDraft) => ({
  rawNormal: draft.rawNormal.trim() === "" ? null : draft.rawNormal.trim(),
  rawDifficult: draft.rawDifficult.trim() === "" ? null : draft.rawDifficult.trim(),
  rawVeryDifficult: draft.rawVeryDifficult.trim() === "" ? null : draft.rawVeryDifficult.trim(),
});
