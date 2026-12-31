import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, ReplaySubject } from 'rxjs';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../util/is-android-web-view';
import { CalendarIntegrationEvent } from '../calendar-integration/calendar-integration.model';
import { CalendarIntegrationService } from '../calendar-integration/calendar-integration.service';
import { HiddenCalendarProvidersService } from '../calendar-integration/hidden-calendar-providers.service';
import { ScheduleCalendarMapEntry } from '../schedule/schedule.model';
import {
  ANDROID_RESUME$,
  WidgetCalendarEventsService,
} from './widget-calendar-events.service';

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

  let resume$: ReplaySubject<void>;
  let oldestSuccessfulFetchAt: ReturnType<typeof signal<number | undefined>>;
  let unansweredProviderIds: ReturnType<typeof signal<string[] | undefined>>;
  let pollIntervalMs: number;
  let triggerRefresh: jasmine.Spy;

  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const NOW = 1_700_000_000_000;

  beforeEach(() => {
    resume$ = new ReplaySubject<void>(1);
    oldestSuccessfulFetchAt = signal<number | undefined>(undefined);
    unansweredProviderIds = signal<string[] | undefined>(['p1', 'p2']);
    pollIntervalMs = MINUTE;
    triggerRefresh = jasmine.createSpy('triggerRefresh');
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(NOW));
  });

  afterEach(() => jasmine.clock().uninstall());

  const setup = (isAndroid: boolean): WidgetCalendarEventsService => {
    calendarEvents$ = new BehaviorSubject(poll(ev('a'), ev('b', 'p2')));
    hiddenProviderIds = signal<string[]>([]);
    TestBed.configureTestingModule({
      providers: [
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: isAndroid },
        {
          provide: CalendarIntegrationService,
          useValue: {
            calendarEvents$,
            oldestSuccessfulFetchAt,
            unansweredProviderIds,
            pollIntervalMs: () => pollIntervalMs,
            triggerRefresh,
          },
        },
        { provide: ANDROID_RESUME$, useValue: resume$ },
        { provide: HiddenCalendarProvidersService, useValue: { hiddenProviderIds } },
      ],
    });
    return TestBed.inject(WidgetCalendarEventsService);
  };

  const ids = (service: WidgetCalendarEventsService): string[] =>
    service.visibleEvents().map((e) => e.id);

  it('passes on the freshness of the calendars once started', () => {
    oldestSuccessfulFetchAt.set(NOW);
    unansweredProviderIds.set(['p1']);
    const service = setup(true);
    expect(service.eventsAsOf()).toBeUndefined();
    expect(service.awaitedProviderIds()).toBeUndefined();

    service.start();

    expect(service.eventsAsOf()).toBe(NOW);
    expect(service.awaitedProviderIds()).toEqual(['p1']);
  });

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

  describe('on resume', () => {
    const resumeAfter = (ageMs: number): void => {
      oldestSuccessfulFetchAt.set(NOW - ageMs);
      resume$.next();
    };

    it('ignores the value replayed on subscribe, but not the first live one', () => {
      // a cold start: the first subscribe of the events fetches on its own
      resume$.next();
      oldestSuccessfulFetchAt.set(NOW - HOUR);
      setup(true).start();
      expect(triggerRefresh).not.toHaveBeenCalled();

      resume$.next();
      expect(triggerRefresh).toHaveBeenCalledTimes(1);
    });

    it('refreshes on the first resume when nothing was replayed', () => {
      setup(true).start();

      resumeAfter(HOUR);
      expect(triggerRefresh).toHaveBeenCalledTimes(1);
    });

    it('refreshes once a poll of a plugin calendar is overdue, and not sooner', () => {
      setup(true).start();

      resumeAfter(MINUTE - 1);
      expect(triggerRefresh).not.toHaveBeenCalled();

      resumeAfter(MINUTE);
      expect(triggerRefresh).toHaveBeenCalledTimes(1);
    });

    it('does not download iCal feeds before their interval is over', () => {
      pollIntervalMs = 2 * HOUR;
      setup(true).start();

      resumeAfter(pollIntervalMs - 1);
      expect(triggerRefresh).not.toHaveBeenCalled();

      resumeAfter(2 * HOUR);
      expect(triggerRefresh).toHaveBeenCalledTimes(1);
    });

    it('refreshes while no calendar has been fetched successfully', () => {
      setup(true).start();

      resume$.next();
      expect(triggerRefresh).toHaveBeenCalledTimes(1);
    });
  });

  describe('the wait for the calendars that answered before', () => {
    let visibility: jasmine.Spy;
    const SECOND = 1000;

    beforeEach(() => {
      visibility = spyOnProperty(document, 'visibilityState').and.returnValue('visible');
    });

    it('ends after 2 minutes on screen, adding up the visits', () => {
      const service = setup(true);
      service.start();

      jasmine.clock().tick(60 * SECOND);
      visibility.and.returnValue('hidden');
      jasmine.clock().tick(10 * MINUTE);
      expect(service.awaitedProviderIds()).toEqual(['p1', 'p2']);

      visibility.and.returnValue('visible');
      jasmine.clock().tick(59 * SECOND);
      expect(service.awaitedProviderIds()).toEqual(['p1', 'p2']);
      jasmine.clock().tick(SECOND);
      expect(service.awaitedProviderIds()).toEqual([]);
    });

    it('ends sooner for each calendar that has answered', () => {
      const service = setup(true);
      service.start();
      jasmine.clock().tick(10 * SECOND);

      unansweredProviderIds.set(['p2']);
      expect(service.awaitedProviderIds()).toEqual(['p2']);

      unansweredProviderIds.set([]);
      expect(service.awaitedProviderIds()).toEqual([]);
    });

    it('leaves out a calendar hidden during the wait', () => {
      const service = setup(true);
      service.start();

      hiddenProviderIds.set(['p2']);
      expect(service.awaitedProviderIds()).toEqual(['p1']);
    });

    it('counts nothing before the start, nor off Android', () => {
      const unstarted = setup(true);
      jasmine.clock().tick(3 * MINUTE);
      expect(unstarted.awaitedProviderIds()).toBeUndefined();

      TestBed.resetTestingModule();
      const offAndroid = setup(false);
      offAndroid.start();
      jasmine.clock().tick(3 * MINUTE);
      expect(offAndroid.awaitedProviderIds()).toBeUndefined();
    });
  });

  it('does nothing off Android', () => {
    const service = setup(false);
    service.start();
    resume$.next();

    expect(resume$.observed).toBeFalse();
    expect(triggerRefresh).not.toHaveBeenCalled();
    expect(calendarEvents$.observed).toBeFalse();
    expect(service.visibleEvents()).toEqual([]);
  });
});
