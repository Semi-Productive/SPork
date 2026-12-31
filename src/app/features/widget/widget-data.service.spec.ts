import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject } from 'rxjs';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../util/is-android-web-view';
import { selectStartOfNextDayDiffMs } from '../../root-store/app-state/app-state.selectors';
import { CalendarIntegrationEvent } from '../calendar-integration/calendar-integration.model';
import { selectTaskEntities } from '../tasks/store/task.selectors';
import { TrackingPresenceService } from '../tracking-presence/tracking-presence.service';
import { selectWidgetPushData } from './store/widget-today-extras.selectors';
import { WidgetCalendarEventsService } from './widget-calendar-events.service';
import { WidgetData } from './widget-data.model';
import {
  getSuperSyncSeq,
  WidgetDataService,
  WidgetPushQueue,
} from './widget-data.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';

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
  const ev = (
    id: string,
    start: number,
    calProviderId = 'p1',
  ): CalendarIntegrationEvent => ({
    id,
    calProviderId,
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
  let eventsAsOf: ReturnType<typeof signal<number | undefined>>;
  let awaitedProviderIds: ReturnType<typeof signal<string[] | undefined>>;
  let lastRunJson: Promise<string | null>;
  let write: jasmine.Spy;
  let service: WidgetDataService;
  let activeProviderId$: BehaviorSubject<SyncProviderId | null>;
  let lastServerSeq: number;

  const setup = (isAndroid: boolean): (() => Promise<WidgetData>) => {
    activeProviderId$ = new BehaviorSubject<SyncProviderId | null>(null);
    events = signal([ev('today', at(10, 9)), ev('tomorrow', at(11, 9))]);
    eventsAsOf = signal<number | undefined>(undefined);
    awaitedProviderIds = signal<string[] | undefined>([]);
    TestBed.configureTestingModule({
      providers: [
        provideMockStore(),
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: isAndroid },
        {
          provide: WidgetCalendarEventsService,
          useValue: {
            visibleEvents: events,
            eventsAsOf,
            awaitedProviderIds,
          },
        },
        {
          provide: TrackingPresenceService,
          useValue: { remoteSessionView: signal(null) },
        },
        {
          provide: SyncProviderManager,
          useValue: {
            activeProviderId$,
            getProviderById: async () => ({
              getLastServerSeq: async () => lastServerSeq,
            }),
            isLocalDataFromOtherTarget: async () => false,
          },
        },
      ],
    });
    store = TestBed.inject(MockStore);
    store.overrideSelector(selectWidgetPushData, data as never);
    store.overrideSelector(selectTaskEntities, {});
    store.overrideSelector(selectStartOfNextDayDiffMs, 0);
    service = TestBed.inject(WidgetDataService);
    write = spyOn<any>(service, '_writeSnapshot').and.resolveTo();
    spyOn<any>(service, '_readSnapshot').and.callFake(() => lastRunJson);
    return async () => {
      expect(await service.pushCurrent()).toBeTrue();
      return JSON.parse(write.calls.mostRecent().args[0] as string);
    };
  };

  beforeEach(() => (lastRunJson = Promise.resolve(null)));

  afterEach(() => store.resetSelectors());

  const written = (): WidgetData =>
    JSON.parse(write.calls.mostRecent().args[0] as string);

  const stored = (id: string, start: number): unknown => ({
    id,
    title: id,
    startsAt: start,
    durationMs: HOUR,
  });

  // what the app's last run wrote: events for the 10th and the 11th, none for the 12th
  const lastRun = (): string =>
    JSON.stringify({
      ...data,
      eventsAsOf: at(9, 18),
      events: [stored('old-10', at(10, 8))],
      nextDays: [
        {
          dayStr: '2026-01-11',
          validUntil: at(12, 0),
          tasks: [],
          events: [stored('old-11', at(11, 8))],
        },
      ],
    });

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

  it('writes nothing for tracking ticks and a fetch that changes nothing', async () => {
    const push = setup(true);
    eventsAsOf.set(at(10, 8));
    await push();
    write.calls.reset();

    for (let i = 0; i < 60; i++) {
      store.overrideSelector(selectWidgetPushData, { ...data } as never);
      store.refreshState();
      await service.pushCurrent();
    }
    eventsAsOf.set(at(10, 9));
    events.set(events().map((e) => ({ ...e })));
    await service.pushCurrent();

    expect(write).not.toHaveBeenCalled();
  });

  it('carries the newest stamp when the content changes', async () => {
    const push = setup(true);
    eventsAsOf.set(at(10, 8));
    expect((await push()).eventsAsOf).toBe(at(10, 8));

    eventsAsOf.set(at(10, 9));
    events.set([ev('new', at(10, 12))]);

    expect((await push()).eventsAsOf).toBe(at(10, 9));
  });

  it('sends no stamp when no calendar is configured', async () => {
    const push = setup(true);

    expect('eventsAsOf' in (await push())).toBeFalse();
  });

  it('writes on pause only when the content or the stamp differs', async () => {
    const push = setup(true);
    eventsAsOf.set(at(10, 8));
    await push();
    write.calls.reset();

    await service.pushCurrent({ isPause: true });
    expect(write).not.toHaveBeenCalled();

    eventsAsOf.set(at(10, 9));
    await service.pushCurrent({ isPause: true });
    expect(write).toHaveBeenCalledTimes(1);
    expect(written().eventsAsOf).toBe(at(10, 9));

    await service.pushCurrent({ isPause: true });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('waits for the cold-start read and keeps the last events', async () => {
    let release!: (json: string) => void;
    lastRunJson = new Promise((resolve) => (release = resolve));
    setup(true);
    awaitedProviderIds.set(undefined);

    const first = service.pushCurrent();
    const second = service.pushCurrent();
    await new Promise((resolve) => setTimeout(resolve));
    expect(write).not.toHaveBeenCalled();

    release(lastRun());
    await Promise.all([first, second]);

    expect(write).toHaveBeenCalledTimes(1);
    expect(idsOf(written())).toEqual(['old-10']);
  });

  it('reuses the last events per day until the calendars are known', async () => {
    lastRunJson = Promise.resolve(lastRun());
    const push = setup(true);
    awaitedProviderIds.set(undefined);
    const payload = await push();

    expect(idsOf(payload)).toEqual(['old-10']);
    expect(idsOf(payload.nextDays![0])).toEqual(['old-11']);
    // a day the last snapshot didn't have gets none
    expect('events' in payload.nextDays![1]).toBeFalse();
    expect(payload.eventsAsOf).toBe(at(9, 18));
  });

  it('reuses the last events only of the calendars that have not answered', async () => {
    lastRunJson = Promise.resolve(
      JSON.stringify({
        ...data,
        eventsAsOf: at(9, 18),
        events: [stored('p1:old', at(10, 8)), stored('p2:old', at(10, 12))],
      }),
    );
    const push = setup(true);
    events.set([
      ev('new', at(10, 9)),
      ev('cached', at(10, 13), 'p2'),
      ev('later', at(12, 9)),
    ]);
    eventsAsOf.set(at(9, 20));
    awaitedProviderIds.set(['p2']);
    const payload = await push();

    expect(idsOf(payload)).toEqual(['p1:new', 'p2:old']);
    // a day the last snapshot has no events for still gets the live ones
    expect(idsOf(payload.nextDays![1])).toEqual(['p1:later']);
    expect(payload.eventsAsOf).toBe(at(9, 20));

    awaitedProviderIds.set([]);
    expect(idsOf(await push())).toEqual(['p1:new', 'p2:cached']);
  });

  it('reuses them by day, not by position, after a day change', async () => {
    lastRunJson = Promise.resolve(lastRun());
    const push = setup(true);
    awaitedProviderIds.set(undefined);
    store.overrideSelector(selectWidgetPushData, {
      ...data,
      dayStr: '2026-01-11',
      validUntil: at(12, 0),
      nextDays: [{ dayStr: '2026-01-12', validUntil: at(13, 0), tasks: [] }],
    } as never);
    store.refreshState();
    const payload = await push();

    expect(idsOf(payload)).toEqual(['old-11']);
    expect('events' in payload.nextDays![0]).toBeFalse();
  });

  it('never goes back to the last events once the calendars have answered', async () => {
    lastRunJson = Promise.resolve(lastRun());
    const push = setup(true);
    awaitedProviderIds.set(undefined);
    await push();

    awaitedProviderIds.set([]);
    expect(idsOf(await push())).toEqual(['p1:today']);

    // e.g. a calendar switched back on, which hasn't been fetched this session
    awaitedProviderIds.set(['p1']);
    events.set([ev('new', at(10, 12))]);
    expect(idsOf(await push())).toEqual(['p1:new']);
  });

  it('lists the live events when the last snapshot cannot be read', async () => {
    lastRunJson = Promise.resolve('not json');
    const push = setup(true);
    awaitedProviderIds.set(undefined);

    expect(idsOf(await push())).toEqual(['p1:today']);
  });

  it('writes the sync position with the events, also when only it changed', async () => {
    const push = setup(true);
    activeProviderId$.next(SyncProviderId.SuperSync);
    lastServerSeq = 42;
    const payload = await push();
    expect(payload.syncedSeq).toBe(42);
    expect(idsOf(payload)).toEqual(['p1:today']);

    lastServerSeq = 43;
    expect((await push()).syncedSeq).toBe(43);
  });
});

describe('getSuperSyncSeq', () => {
  const managerFor = (
    activeId: SyncProviderId | null,
    getLastServerSeq: () => Promise<number>,
    isFromOtherTarget = false,
  ): SyncProviderManager =>
    ({
      activeProviderId$: new BehaviorSubject(activeId),
      getProviderById: async (id: SyncProviderId) => ({ id, getLastServerSeq }),
      isLocalDataFromOtherTarget: async () => isFromOtherTarget,
    }) as unknown as SyncProviderManager;

  it('returns how far this device has applied SuperSync changes', async () => {
    const manager = managerFor(SyncProviderId.SuperSync, async () => 42);
    expect(await getSuperSyncSeq(manager)).toBe(42);
  });

  it('returns null without SuperSync, whose numbers mean nothing elsewhere', async () => {
    expect(await getSuperSyncSeq(managerFor(null, async () => 42))).toBeNull();
    expect(
      await getSuperSyncSeq(managerFor(SyncProviderId.WebDAV, async () => 42)),
    ).toBeNull();
  });

  it('returns null while the tasks here are still those of another account', async () => {
    const manager = managerFor(SyncProviderId.SuperSync, async () => 42, true);
    expect(await getSuperSyncSeq(manager)).toBeNull();
  });

  it('returns null when the read fails, so the snapshot is still pushed', async () => {
    const manager = managerFor(SyncProviderId.SuperSync, async () => {
      throw new Error('no storage');
    });
    expect(await getSuperSyncSeq(manager)).toBeNull();
  });
});
