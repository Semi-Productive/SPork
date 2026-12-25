import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../util/is-android-web-view';
import { CalendarIntegrationEvent } from '../calendar-integration/calendar-integration.model';
import { CalendarIntegrationService } from '../calendar-integration/calendar-integration.service';
import { HiddenCalendarProvidersService } from '../calendar-integration/hidden-calendar-providers.service';
import { ScheduleCalendarMapEntry } from '../schedule/schedule.model';
import { WidgetCalendarEventsService } from './widget-calendar-events.service';

const ev = (id: string, calProviderId = 'p1'): CalendarIntegrationEvent => ({
  id,
  calProviderId,
  title: `Event ${id}`,
  start: 1000,
  duration: 1000,
  issueProviderKey: 'ICAL',
});

// every poll returns new objects
const poll = (...items: CalendarIntegrationEvent[]): ScheduleCalendarMapEntry[] => [
  { items: items.map((item) => ({ ...item })) },
];

describe('WidgetCalendarEventsService', () => {
  let calendarEvents$: BehaviorSubject<ScheduleCalendarMapEntry[]>;
  let hiddenProviderIds: ReturnType<typeof signal<string[]>>;

  const setup = (isAndroid: boolean): WidgetCalendarEventsService => {
    calendarEvents$ = new BehaviorSubject(poll(ev('a'), ev('b', 'p2')));
    hiddenProviderIds = signal<string[]>([]);
    TestBed.configureTestingModule({
      providers: [
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: isAndroid },
        { provide: CalendarIntegrationService, useValue: { calendarEvents$ } },
        { provide: HiddenCalendarProvidersService, useValue: { hiddenProviderIds } },
      ],
    });
    return TestBed.inject(WidgetCalendarEventsService);
  };

  const ids = (service: WidgetCalendarEventsService): string[] =>
    service.visibleEvents().map((e) => e.id);

  it('holds the events of every calendar once started', () => {
    const service = setup(true);
    service.start();

    expect(ids(service)).toEqual(['a', 'b']);
  });

  it('does not change for a poll with equal content', () => {
    const service = setup(true);
    service.start();
    const first = service.visibleEvents();

    calendarEvents$.next(poll(ev('a'), ev('b', 'p2')));
    expect(service.visibleEvents()).toBe(first);

    calendarEvents$.next(poll({ ...ev('a'), title: 'Moved' }, ev('b', 'p2')));
    expect(service.visibleEvents()).not.toBe(first);
    expect(service.visibleEvents()[0].title).toBe('Moved');
  });

  it('follows the hidden calendars', () => {
    const service = setup(true);
    service.start();

    hiddenProviderIds.set(['p2']);
    expect(ids(service)).toEqual(['a']);

    hiddenProviderIds.set([]);
    expect(ids(service)).toEqual(['a', 'b']);
  });

  it('does nothing off Android', () => {
    const service = setup(false);
    service.start();

    expect(calendarEvents$.observed).toBeFalse();
    expect(service.visibleEvents()).toEqual([]);
  });
});
