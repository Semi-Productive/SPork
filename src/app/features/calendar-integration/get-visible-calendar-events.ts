import { CalendarIntegrationEvent } from './calendar-integration.model';

/**
 * Leaves out the events of calendars hidden in Schedule's legend. The same rule
 * `ScheduleService` applies to its own entries.
 */
export const getVisibleCalendarEvents = (
  events: CalendarIntegrationEvent[],
  hiddenProviderIds: readonly string[],
): CalendarIntegrationEvent[] =>
  hiddenProviderIds.length
    ? events.filter((ev) => !hiddenProviderIds.includes(ev.calProviderId))
    : events;
