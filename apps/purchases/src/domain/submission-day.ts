const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** FR-PU12. */
export const DAILY_SUBMISSION_LIMIT = 10;

// The day of the limit is the customer's day at the mall: Brasília time, UTC-3 all year since
// daylight saving time ended in 2019.
const BRASILIA_OFFSET_MS = -3 * HOUR_MS;

/** The day a submission counts towards, as `YYYY-MM-DD`. */
export function submissionDayOf(now: Date): string {
  return new Date(now.getTime() + BRASILIA_OFFSET_MS).toISOString().slice(0, 10);
}

/** When the next day of submissions starts: midnight in Brasília, 03:00 UTC. */
export function nextSubmissionDayAt(now: Date): Date {
  const local = now.getTime() + BRASILIA_OFFSET_MS;
  return new Date(Math.floor(local / DAY_MS) * DAY_MS + DAY_MS - BRASILIA_OFFSET_MS);
}
