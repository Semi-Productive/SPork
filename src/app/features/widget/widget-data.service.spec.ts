import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../util/is-android-web-view';
import { selectStartOfNextDayDiffMs } from '../../root-store/app-state/app-state.selectors';
import { CalendarIntegrationEvent } from '../calendar-integration/calendar-integration.model';
import { selectTaskEntities } from '../tasks/store/task.selectors';
import { TrackingPresenceService } from '../tracking-presence/tracking-presence.service';
import { selectWidgetPushData } from './store/widget-today-extras.selectors';
import { WidgetCalendarEventsService } from './widget-calendar-events.service';
import { WidgetData } from './widget-data.model';
import { WidgetDataService, WidgetPushQueue } from './widget-data.service';

describe('WidgetPushQueue', () => {
  it('runs native snapshot writes sequentially', async () => {
    const queue = new WidgetPushQueue();
    const order: string[] = [];
    let releaseFirst!: (value: boolean) => void;
    const firstGate = new Promise<boolean>((resolve) => {
      releaseFirst = resolve;
    });

    const first = queue.enqueue(async () => {
      order.push('first-start');
      return firstGate;
    });
    const second = queue.enqueue(async () => {
      order.push('second-start');
      return true;
    });
    await Promise.resolve();

    expect(order).toEqual(['first-start']);
    releaseFirst(true);
    await Promise.all([first, second]);
    expect(order).toEqual(['first-start', 'second-start']);
  });

  it('continues after a failed write', async () => {
    const queue = new WidgetPushQueue();
    const second = jasmine.createSpy('second').and.resolveTo(true);

    await expectAsync(
      queue.enqueue(async () => {
        throw new Error('failed');
      }),
    ).toBeRejectedWithError('failed');
    await expectAsync(queue.enqueue(second)).toBeResolvedTo(true);

    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('WidgetDataService calendar events', () => {
  const HOUR = 60 * 60 * 1000;
  const at = (day: number, hour: number): number =>
    new Date(2026, 0, day, hour).getTime();
  const ev = (id: string, start: number): CalendarIntegrationEvent => ({
    id,
    calProviderId: 'p1',
    title: `Event ${id}`,
    start,
    duration: HOUR,
    issueProviderKey: 'ICAL',
  });
  const data: WidgetData = {
    v: 1,
    dayStr: '2026-01-10',
    validUntil: at(11, 0),
    tasks: [],
    projectColors: {},
    currentTask: null,
    nextDays: [
      { dayStr: '2026-01-11', validUntil: at(12, 0), tasks: [] },
      { dayStr: '2026-01-12', validUntil: at(13, 0), tasks: [] },
    ],
  } as unknown as WidgetData;

  let events: ReturnType<typeof signal<CalendarIntegrationEvent[]>>;
  let store: MockStore;

  const setup = (isAndroid: boolean): (() => Promise<WidgetData>) => {
    events = signal([ev('today', at(10, 9)), ev('tomorrow', at(11, 9))]);
    TestBed.configureTestingModule({
      providers: [
        provideMockStore(),
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: isAndroid },
        {
          provide: WidgetCalendarEventsService,
          useValue: { visibleEvents: events },
        },
        {
          provide: TrackingPresenceService,
          useValue: { remoteSessionView: signal(null) },
        },
      ],
    });
    store = TestBed.inject(MockStore);
    store.overrideSelector(selectWidgetPushData, data as never);
    store.overrideSelector(selectTaskEntities, {});
    store.overrideSelector(selectStartOfNextDayDiffMs, 0);
    const service = TestBed.inject(WidgetDataService);
    const write = spyOn<any>(service, '_writeSnapshot').and.resolveTo();
    return async () => {
      expect(await service.pushCurrent()).toBeTrue();
      return JSON.parse(write.calls.mostRecent().args[0] as string);
    };
  };

  afterEach(() => store.resetSelectors());

  const idsOf = (day: { events?: { id: string }[] }): string[] | undefined =>
    day.events?.map((e) => e.id);

  it('adds each day its events on Android', async () => {
    const push = setup(true);
    const payload = await push();

    expect(idsOf(payload)).toEqual(['p1:today']);
    expect(idsOf(payload.nextDays![0])).toEqual(['p1:tomorrow']);
    // a day without events gets no field, like a snapshot from an older app
    expect('events' in payload.nextDays![1]).toBeFalse();
  });

  it('writes the changed events on the next push', async () => {
    const push = setup(true);
    await push();

    events.set([ev('new', at(10, 12))]);
    const payload = await push();

    expect(idsOf(payload)).toEqual(['p1:new']);
    expect('events' in payload.nextDays![0]).toBeFalse();
  });

  it('counts an event before the start of the next day to the day before', async () => {
    const push = setup(true);
    events.set([ev('late', at(11, 2))]);
    expect(idsOf((await push()).nextDays![0])).toEqual(['p1:late']);

    store.overrideSelector(selectStartOfNextDayDiffMs, 4 * HOUR);
    store.refreshState();
    const payload = await push();

    expect(idsOf(payload)).toEqual(['p1:late']);
    expect('events' in payload.nextDays![0]).toBeFalse();
  });

  it('adds no events to the iOS payload', async () => {
    const push = setup(false);
    const payload = await push();

    expect(payload).toEqual(data);
  });
});
