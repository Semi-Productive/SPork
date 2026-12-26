import { getDbDateStrWithOffset } from '../../../util/get-db-date-str';
import { CalendarIntegrationEvent } from '../../calendar-integration/calendar-integration.model';
import { getCalendarEventDayKeys } from '../../planner/store/planner.selectors';
import { isAllDayCalendarEvent } from '../../schedule/schedule.model';

/**
 * Whether an event is listed on the logical day `todayStr`. A timed event under 24 h
 * is on every day it overlaps, so one from 22:00 to 02:00 is on both; all-day and
 * longer events follow the planner's day rule.
 */
export const isEventOnLogicalDay = (
  ev: CalendarIntegrationEvent,
  todayStr: string,
  offsetMs: number,
): boolean => {
  if (isAllDayCalendarEvent(ev)) {
    return getCalendarEventDayKeys(ev, offsetMs, todayStr).includes(todayStr);
  }
  // the end is exclusive; an event without a length still has its start day
  const lastMs = ev.start + Math.max(ev.duration, 1) - 1;
  return (
    getDbDateStrWithOffset(ev.start, offsetMs) <= todayStr &&
    getDbDateStrWithOffset(lastMs, offsetMs) >= todayStr
  );
};
