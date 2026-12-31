import { CalendarIntegrationEvent } from '../../calendar-integration/calendar-integration.model';
import { isEventOnLogicalDay } from './build-today-agenda';

const H = 60 * 60 * 1000;
// local dates, so the cases hold in every zone; June has no DST change
const at = (day: number, hour = 0, min = 0): number =>
  new Date(2026, 5, day, hour, min).getTime();
const ev = (
  start: number,
  duration: number,
  isAllDay?: boolean,
): CalendarIntegrationEvent => ({
  id: 'e',
  calProviderId: 'p',
  title: 'E',
  issueProviderKey: 'ICAL',
  start,
  duration,
  ...(isAllDay ? { isAllDay } : {}),
});
const daysOf = (e: CalendarIntegrationEvent, offsetMs = 0): number[] =>
  [8, 9, 10, 11, 12, 13].filter((d) =>
    isEventOnLogicalDay(e, `2026-06-${String(d).padStart(2, '0')}`, offsetMs),
  );

describe('isEventOnLogicalDay()', () => {
  it('should list an all-day event on every day it covers', () => {
    expect(daysOf(ev(at(10), 72 * H, true))).toEqual([10, 11, 12]);
  });

  it('should list a timed event of 24h or more on every day it covers', () => {
    expect(daysOf(ev(at(10, 12), 24 * H))).toEqual([10, 11]);
  });

  it('should not move a date-valued all-day event by the start-of-next-day offset', () => {
    expect(daysOf(ev(at(10), 24 * H, true), 4 * H)).toEqual([10]);
  });

  it('should apply the offset to a timed event of 24h or more', () => {
    expect(daysOf(ev(at(11, 2), 24 * H), 4 * H)).toEqual([10, 11]);
  });

  it('should list a 22:00-02:00 event on both days', () => {
    expect(daysOf(ev(at(10, 22), 4 * H))).toEqual([10, 11]);
  });

  it('should not list a timed event on the day that starts when it ends', () => {
    expect(daysOf(ev(at(10, 23), H))).toEqual([10]);
  });

  it('should list a timed event without a length on its start day', () => {
    expect(daysOf(ev(at(10), 0))).toEqual([10]);
  });

  it('should use the start-of-next-day offset for timed events', () => {
    // 01:00-02:00 still belongs to the 10th; 03:00-05:00 overlaps both sides of 04:00
    expect(daysOf(ev(at(11, 1), H), 4 * H)).toEqual([10]);
    expect(daysOf(ev(at(11, 3), 2 * H), 4 * H)).toEqual([10, 11]);
  });
});
