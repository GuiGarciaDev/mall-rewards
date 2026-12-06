import { nextSubmissionDayAt, submissionDayOf } from './submission-day';

describe('submission day', () => {
  it.each([
    ['2026-12-10T02:59:59.999Z', '2026-12-09'],
    ['2026-12-10T03:00:00.000Z', '2026-12-10'],
    ['2026-12-11T02:59:59.999Z', '2026-12-10'],
    ['2027-01-01T02:59:59.999Z', '2026-12-31'],
  ])('FR-PU12: %s counts towards the Brasília day %s', (instant, day) => {
    expect(submissionDayOf(new Date(instant))).toBe(day);
  });

  it.each([
    ['2026-12-10T03:00:00.000Z', '2026-12-11T03:00:00.000Z'],
    ['2026-12-10T12:00:00.000Z', '2026-12-11T03:00:00.000Z'],
    ['2026-12-11T02:59:59.999Z', '2026-12-11T03:00:00.000Z'],
  ])('FR-PU12: after a submission at %s the next day starts at %s', (instant, next) => {
    expect(nextSubmissionDayAt(new Date(instant)).toISOString()).toBe(next);
  });
});
