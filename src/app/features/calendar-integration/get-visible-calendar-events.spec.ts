import { CalendarIntegrationEvent } from './calendar-integration.model';
import { getVisibleCalendarEvents } from './get-visible-calendar-events';

const ev = (id: string, calProviderId: string): CalendarIntegrationEvent => ({
  id,
  calProviderId,
  title: id,
  start: 0,
  duration: 0,
  issueProviderKey: 'ICAL',
});

describe('getVisibleCalendarEvents()', () => {
  const events = [ev('1', 'a'), ev('2', 'b'), ev('3', 'a')];

  it('should leave out the events of hidden calendars', () => {
    expect(getVisibleCalendarEvents(events, ['a'])).toEqual([events[1]]);
  });

  it('should return the same list when nothing is hidden', () => {
    expect(getVisibleCalendarEvents(events, [])).toBe(events);
  });
});
