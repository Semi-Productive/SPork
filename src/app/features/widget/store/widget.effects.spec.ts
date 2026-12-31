import {
  drainWidgetDoneQueue,
  ackWidgetDoneQueueOnceWritten,
  getDeliverableDoneTargets,
  getTaskDoneChangesToApply,
  getWidgetListRoute,
  WidgetEffects,
} from './widget.effects';
import { signal } from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideMockStore } from '@ngrx/store/testing';
import { Observable } from 'rxjs';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../../util/is-android-web-view';
import { SnackService } from '../../../core/snack/snack.service';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { OperationCaptureService } from '../../../op-log/capture/operation-capture.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { ANDROID_CAPTURE_INBOX } from '../../android/android-capture-import.service';
import { TaskService } from '../../tasks/task.service';
import { TrackingPresenceService } from '../../tracking-presence/tracking-presence.service';
import { WidgetCalendarEventsService } from '../widget-calendar-events.service';
import { WidgetDataService } from '../widget-data.service';
import { Task } from '../../tasks/task.model';
import { Dictionary } from '@ngrx/entity';
import { Project } from '../../project/project.model';
import { Tag } from '../../tag/tag.model';
import type { WidgetDoneQueueLease } from '../widget-data.service';

/**
 * The effects themselves are gated by IS_WIDGET_PLATFORM (false in tests), so
 * we test the drain decision logic directly (repo convention, see
 * android-sync-bridge.effects.spec.ts).
 */
describe('WidgetEffects - getTaskDoneChangesToApply', () => {
  const entities = (...tasks: { id: string; isDone?: boolean }[]): Dictionary<Task> =>
    Object.fromEntries(
      tasks.map((t) => [t.id, { id: t.id, isDone: !!t.isDone } as Task]),
    );

  it('should mark undone tasks done', () => {
    expect(
      getTaskDoneChangesToApply(
        '{"a":true,"b":true}',
        entities({ id: 'a' }, { id: 'b' }),
      ),
    ).toEqual([
      { id: 'a', isDone: true },
      { id: 'b', isDone: true },
    ]);
  });

  it('should mark done tasks undone', () => {
    expect(
      getTaskDoneChangesToApply('{"a":false}', entities({ id: 'a', isDone: true })),
    ).toEqual([{ id: 'a', isDone: false }]);
  });

  it('should skip tasks deleted since the tap', () => {
    expect(
      getTaskDoneChangesToApply('{"gone":true,"a":true}', entities({ id: 'a' })),
    ).toEqual([{ id: 'a', isDone: true }]);
  });

  it('should skip tasks already in the target state (no redundant update ops)', () => {
    expect(
      getTaskDoneChangesToApply(
        '{"a":true,"b":true}',
        entities({ id: 'a', isDone: true }, { id: 'b' }),
      ),
    ).toEqual([{ id: 'b', isDone: true }]);
  });

  it('should treat a done→undone round trip as a no-op', () => {
    // last-wins map: tapping done then undone before the app runs → target false
    expect(getTaskDoneChangesToApply('{"a":false}', entities({ id: 'a' }))).toEqual([]);
  });

  it('only applies new or changed native targets while a previous read awaits acknowledgement', () => {
    const tasks = entities(
      { id: 'reopened' },
      { id: 'toggled', isDone: true },
      { id: 'new' },
    );
    expect(
      getTaskDoneChangesToApply(
        '{"reopened":true,"toggled":false,"new":true}',
        tasks,
        '{"reopened":true,"toggled":true}',
      ),
    ).toEqual([
      { id: 'toggled', isDone: false },
      { id: 'new', isDone: true },
    ]);
  });

  it('should return empty for invalid JSON', () => {
    expect(getTaskDoneChangesToApply('not json', entities({ id: 'a' }))).toEqual([]);
  });

  it('should return empty for non-object JSON', () => {
    expect(getTaskDoneChangesToApply('["a"]', entities({ id: 'a' }))).toEqual([]);
    expect(getTaskDoneChangesToApply('null', entities({ id: 'a' }))).toEqual([]);
  });

  it('should skip non-boolean target values', () => {
    expect(getTaskDoneChangesToApply('{"a":"true"}', entities({ id: 'a' }))).toEqual([]);
  });
});

describe('WidgetEffects - getDeliverableDoneTargets', () => {
  const entities = (...ids: string[]): Dictionary<Task> =>
    Object.fromEntries(ids.map((id) => [id, { id, isDone: false } as Task]));

  it('delivers the read unchanged, without reading the inbox, when every task exists', () => {
    const readInbox = jasmine.createSpy('readPendingCaptureIds');
    expect(getDeliverableDoneTargets('{"a":true}', entities('a'), readInbox)).toBe(
      '{"a":true}',
    );
    expect(readInbox).not.toHaveBeenCalled();
  });

  it('holds the target of a quick add the app has not imported yet', () => {
    expect(
      getDeliverableDoneTargets(
        '{"a":true,"c":true}',
        entities('a'),
        () => new Set(['c']),
      ),
    ).toBe('{"a":true}');
  });

  it('delivers the target of a task deleted since the tap, so it is acknowledged', () => {
    expect(
      getDeliverableDoneTargets(
        '{"gone":true,"c":false}',
        entities(),
        () => new Set(['c']),
      ),
    ).toBe('{"gone":true}');
    expect(getDeliverableDoneTargets('{"gone":true}', entities(), () => new Set())).toBe(
      '{"gone":true}',
    );
  });

  it('holds every target without a task while the inbox cannot be read', () => {
    expect(
      getDeliverableDoneTargets('{"a":true,"gone":true}', entities('a'), () => null),
    ).toBe('{"a":true}');
  });

  it('leaves an unreadable read to getTaskDoneChangesToApply', () => {
    expect(getDeliverableDoneTargets('not json', entities(), () => null)).toBe(
      'not json',
    );
  });
});

/**
 * A device in miniature: the native done queue (last tap wins; an
 * acknowledgement removes an entry only with the same target, as
 * WidgetDoneQueue.withoutAcknowledged does, see WidgetDoneQueueTest.kt), the
 * capture inbox, and the app's tasks with every op it writes. `drain` does what
 * WidgetEffects' Android drain does with these pure helpers; `importCaptures`
 * what NativeCaptureImporter does: one addTask per capture with the capture id
 * as task id, then the acknowledgement.
 */
describe('WidgetEffects - a done tap on a quick add the app has not imported yet', () => {
  const C = 'c0ffee00-0000-4000-8000-000000000001';

  const device = (): {
    quickAdd: (id: string) => void;
    tap: (id: string, isDone: boolean) => void;
    importCaptures: () => void;
    drain: (opts?: { isAckDeferred?: boolean }) => void;
    restart: () => void;
    deleteTask: (id: string) => void;
    queue: Map<string, boolean>;
    tasks: () => Dictionary<Task>;
    ops: string[];
  } => {
    const queue = new Map<string, boolean>();
    const inbox = new Set<string>();
    let tasks: Dictionary<Task> = {};
    const ops: string[] = [];
    // WidgetEffects._unacknowledgedQueue: in memory, gone when the app is killed.
    let unacknowledgedJson: string | undefined;
    return {
      quickAdd: (id) => inbox.add(id),
      tap: (id, isDone) => queue.set(id, isDone),
      importCaptures: () => {
        for (const id of [...inbox]) {
          if (!tasks[id]) {
            tasks = { ...tasks, [id]: { id, isDone: false } as Task };
            ops.push(`addTask ${id}`);
          }
          inbox.delete(id);
        }
      },
      drain: ({ isAckDeferred = false } = {}) => {
        if (queue.size === 0) {
          return;
        }
        const deliveredJson = getDeliverableDoneTargets(
          JSON.stringify(Object.fromEntries(queue)),
          tasks,
          () => new Set(inbox),
        );
        for (const change of getTaskDoneChangesToApply(
          deliveredJson,
          tasks,
          unacknowledgedJson,
        )) {
          tasks = {
            ...tasks,
            [change.id]: { ...tasks[change.id], isDone: change.isDone } as Task,
          };
          ops.push(`${change.isDone ? 'setDone' : 'setUnDone'} ${change.id}`);
        }
        unacknowledgedJson = deliveredJson;
        if (isAckDeferred) {
          return;
        }
        for (const [id, isDone] of Object.entries(JSON.parse(deliveredJson))) {
          if (queue.get(id) === isDone) {
            queue.delete(id);
          }
        }
        unacknowledgedJson = undefined;
      },
      restart: () => {
        unacknowledgedJson = undefined;
      },
      deleteTask: (id) => {
        tasks = Object.fromEntries(Object.entries(tasks).filter(([key]) => key !== id));
      },
      queue,
      tasks: () => tasks,
      ops,
    };
  };

  it('creates the task, then applies the tap, when the drain runs before the import', () => {
    // Cold start: the drain does not wait for the initial sync, the import does.
    const d = device();
    d.quickAdd(C);
    d.tap(C, true);
    d.drain();
    expect(d.ops).toEqual([]);
    expect(d.queue.get(C)).toBeTrue();

    d.importCaptures();
    d.drain(); // requested by the import
    expect(d.ops).toEqual([`addTask ${C}`, `setDone ${C}`]);
    expect(d.tasks()[C]?.isDone).toBeTrue();
    expect(d.queue.size).toBe(0);
  });

  it('applies the tap when the import runs before the drain', () => {
    const d = device();
    d.quickAdd(C);
    d.tap(C, true);
    d.importCaptures();
    d.drain();
    expect(d.ops).toEqual([`addTask ${C}`, `setDone ${C}`]);
    expect(d.queue.size).toBe(0);
  });

  it('creates the task open, with no second op, after a tap and an untap', () => {
    const d = device();
    d.quickAdd(C);
    d.tap(C, true);
    d.tap(C, false);
    d.drain();
    d.importCaptures();
    d.drain();
    expect(d.ops).toEqual([`addTask ${C}`]);
    expect(d.tasks()[C]?.isDone).toBeFalse();
    expect(d.queue.size).toBe(0);
  });

  it('applies the tap on the next start when the app is killed between import and drain', () => {
    const d = device();
    d.quickAdd(C);
    d.tap(C, true);
    d.drain();
    d.importCaptures(); // persisted before the capture is acknowledged
    d.restart(); // killed before the requested drain ran
    expect(d.queue.get(C)).toBeTrue();

    d.drain(); // cold start
    expect(d.ops).toEqual([`addTask ${C}`, `setDone ${C}`]);
    expect(d.queue.size).toBe(0);
  });

  it('applies the tap although an earlier read that held it is not acknowledged yet', () => {
    // The held target is not part of the delivered read, so it is not mistaken
    // for one already applied in memory.
    const d = device();
    d.quickAdd(C);
    d.tap(C, true);
    d.drain({ isAckDeferred: true });
    d.importCaptures();
    d.drain();
    expect(d.ops).toEqual([`addTask ${C}`, `setDone ${C}`]);
    expect(d.queue.size).toBe(0);
  });

  it('keeps the tap for as long as the capture waits to be imported', () => {
    const d = device();
    d.quickAdd(C);
    d.tap(C, true);
    d.drain();
    d.drain();
    expect(d.queue.get(C)).toBeTrue();
    expect(d.ops).toEqual([]);
  });

  it('drops the tap once neither the capture nor its task exists', () => {
    const d = device();
    d.quickAdd(C);
    d.tap(C, true);
    d.drain();
    d.importCaptures();
    d.deleteTask(C); // deleted in the app before the requested drain
    d.drain();
    expect(d.ops).toEqual([`addTask ${C}`]);
    expect(d.queue.size).toBe(0);
  });
});

describe('drainWidgetDoneQueue', () => {
  const taskEntities = (...tasks: { id: string; isDone?: boolean }[]): Dictionary<Task> =>
    Object.fromEntries(
      tasks.map((task) => [task.id, { id: task.id, isDone: !!task.isDone } as Task]),
    );
  const stablePersistence = {
    hasUnrecoveredPersistFailure: (): boolean => false,
    isInSyncWindow: (): boolean => false,
    waitUntilOutsideSyncWindow: async (): Promise<void> => undefined,
  };
  const lease = (queueJson: string): WidgetDoneQueueLease => ({
    queueJson,
    acknowledgementToken: 'lease-token',
  });

  it('reads current task state after acquiring the native queue lease', async () => {
    const callOrder: string[] = [];

    await drainWidgetDoneQueue({
      ...stablePersistence,
      waitUntilOutsideSyncWindow: async () => {
        callOrder.push('waitUntilOutsideSyncWindow');
      },
      readQueue: async () => {
        callOrder.push('readQueue');
        return lease('{"a":true}');
      },
      readTaskEntities: async () => {
        callOrder.push('readTaskEntities');
        return taskEntities({ id: 'a' });
      },
      setDone: () => callOrder.push('setDone'),
      setUnDone: () => callOrder.push('setUnDone'),
      flushPendingWrites: async () => {
        callOrder.push('flushPendingWrites');
      },
      pushSnapshot: async () => {
        callOrder.push('pushSnapshot');
        return true;
      },
      acknowledgeQueue: async () => {
        callOrder.push('acknowledgeQueue');
      },
    });

    expect(callOrder).toEqual([
      'waitUntilOutsideSyncWindow',
      'readQueue',
      'waitUntilOutsideSyncWindow',
      'readTaskEntities',
      'setDone',
      'flushPendingWrites',
      'pushSnapshot',
      'acknowledgeQueue',
    ]);
  });

  it('keeps the queue leased when durable op-log persistence fails', async () => {
    const acknowledgeQueue = jasmine.createSpy('acknowledgeQueue');

    await expectAsync(
      drainWidgetDoneQueue({
        ...stablePersistence,
        readQueue: async () => lease('{"a":true}'),
        readTaskEntities: async () => taskEntities({ id: 'a' }),
        setDone: () => undefined,
        setUnDone: () => undefined,
        flushPendingWrites: async () => {
          throw new Error('write failed');
        },
        pushSnapshot: async () => true,
        acknowledgeQueue,
      }),
    ).toBeRejectedWithError('write failed');

    expect(acknowledgeQueue).not.toHaveBeenCalled();
  });

  it('acknowledges a no-op target without creating a redundant operation', async () => {
    const setDone = jasmine.createSpy('setDone');
    const acknowledgeQueue = jasmine.createSpy('acknowledgeQueue');

    const changeCount = await drainWidgetDoneQueue({
      ...stablePersistence,
      readQueue: async () => lease('{"a":true}'),
      readTaskEntities: async () => taskEntities({ id: 'a', isDone: true }),
      setDone,
      setUnDone: () => undefined,
      flushPendingWrites: async () => undefined,
      pushSnapshot: async () => true,
      acknowledgeQueue,
    });

    expect(changeCount).toBe(0);
    expect(setDone).not.toHaveBeenCalled();
    expect(acknowledgeQueue).toHaveBeenCalledOnceWith(lease('{"a":true}'));
  });

  it('does not acknowledge when there is no queued target', async () => {
    const readTaskEntities = jasmine.createSpy('readTaskEntities');
    const acknowledgeQueue = jasmine.createSpy('acknowledgeQueue');

    const changeCount = await drainWidgetDoneQueue({
      ...stablePersistence,
      readQueue: async () => null,
      readTaskEntities,
      setDone: () => undefined,
      setUnDone: () => undefined,
      flushPendingWrites: async () => undefined,
      pushSnapshot: async () => true,
      acknowledgeQueue,
    });

    expect(changeCount).toBe(0);
    expect(readTaskEntities).not.toHaveBeenCalled();
    expect(acknowledgeQueue).not.toHaveBeenCalled();
  });

  it('keeps the queue leased when the updated native snapshot cannot be persisted', async () => {
    const acknowledgeQueue = jasmine.createSpy('acknowledgeQueue');

    await expectAsync(
      drainWidgetDoneQueue({
        ...stablePersistence,
        readQueue: async () => lease('{"a":true}'),
        readTaskEntities: async () => taskEntities({ id: 'a' }),
        setDone: () => undefined,
        setUnDone: () => undefined,
        flushPendingWrites: async () => undefined,
        pushSnapshot: async () => false,
        acknowledgeQueue,
      }),
    ).toBeRejectedWithError(
      'Failed to persist widget snapshot after draining done queue',
    );

    expect(acknowledgeQueue).not.toHaveBeenCalled();
  });

  it('keeps the lease when the real persistence path records a swallowed write failure', async () => {
    let hasPersistFailure = false;
    const acknowledgeQueue = jasmine.createSpy('acknowledgeQueue');

    await expectAsync(
      drainWidgetDoneQueue({
        ...stablePersistence,
        hasUnrecoveredPersistFailure: () => hasPersistFailure,
        readQueue: async () => lease('{"a":true}'),
        readTaskEntities: async () => taskEntities({ id: 'a' }),
        setDone: () => undefined,
        setUnDone: () => undefined,
        flushPendingWrites: async () => {
          hasPersistFailure = true;
        },
        pushSnapshot: async () => true,
        acknowledgeQueue,
      }),
    ).toBeRejectedWithError('Widget task operation failed to persist');

    expect(acknowledgeQueue).not.toHaveBeenCalled();
  });

  it('refuses a later no-op acknowledgement after any earlier write failure in the process', async () => {
    const acknowledgeQueue = jasmine.createSpy('acknowledgeQueue');

    await expectAsync(
      drainWidgetDoneQueue({
        ...stablePersistence,
        hasUnrecoveredPersistFailure: () => true,
        readQueue: async () => lease('{"a":true}'),
        readTaskEntities: async () => taskEntities({ id: 'a', isDone: true }),
        setDone: () => undefined,
        setUnDone: () => undefined,
        flushPendingWrites: async () => undefined,
        pushSnapshot: async () => true,
        acknowledgeQueue,
      }),
    ).toBeRejectedWithError(
      'Cannot drain widget queue after an op-log persistence failure',
    );

    expect(acknowledgeQueue).not.toHaveBeenCalled();
  });

  it('re-reads task state if a sync window opens during the async handoff', async () => {
    let isInSyncWindow = false;
    let readCount = 0;
    const setDone = jasmine.createSpy('setDone');

    await drainWidgetDoneQueue({
      ...stablePersistence,
      isInSyncWindow: () => isInSyncWindow,
      waitUntilOutsideSyncWindow: async () => {
        isInSyncWindow = false;
      },
      readQueue: async () => lease('{"a":true}'),
      readTaskEntities: async () => {
        readCount++;
        if (readCount === 1) {
          isInSyncWindow = true;
          return taskEntities({ id: 'a' });
        }
        return taskEntities({ id: 'a', isDone: true });
      },
      setDone,
      setUnDone: () => undefined,
      flushPendingWrites: async () => undefined,
      pushSnapshot: async () => true,
      acknowledgeQueue: async () => undefined,
    });

    expect(readCount).toBe(2);
    expect(setDone).not.toHaveBeenCalled();
  });
});

describe('WidgetEffects - ackWidgetDoneQueueOnceWritten', () => {
  it('should acknowledge the read queue only after the op writes finished', async () => {
    const calls: string[] = [];
    let finishFlush!: () => void;
    const done = ackWidgetDoneQueueOnceWritten('{"a":true}', {
      flushPendingWrites: () =>
        new Promise<void>((resolve) => {
          finishFlush = () => {
            calls.push('flushed');
            resolve();
          };
        }),
      hasUnrecoveredPersistFailure: () => false,
      hasDeferredWrites: () => false,
      ack: (queueJson) => calls.push(`ack ${queueJson}`),
    });

    await Promise.resolve();
    expect(calls).toEqual([]);

    finishFlush();
    await done;
    expect(calls).toEqual(['flushed', 'ack {"a":true}']);
  });

  it('should keep the queue when the op writes did not finish', async () => {
    const ack = jasmine.createSpy('ack');
    await ackWidgetDoneQueueOnceWritten('{"a":true}', {
      flushPendingWrites: () => Promise.reject(new Error('flush timeout')),
      hasUnrecoveredPersistFailure: () => false,
      hasDeferredWrites: () => false,
      ack,
    });
    expect(ack).not.toHaveBeenCalled();
  });

  it('should keep the queue when an op write failed', async () => {
    const ack = jasmine.createSpy('ack');
    await ackWidgetDoneQueueOnceWritten('{"a":true}', {
      flushPendingWrites: () => Promise.resolve(),
      hasUnrecoveredPersistFailure: () => true,
      hasDeferredWrites: () => false,
      ack,
    });
    expect(ack).not.toHaveBeenCalled();
  });

  it('should keep the queue while a tap applied during a sync is still unwritten', async () => {
    const ack = jasmine.createSpy('ack');
    const flush = jasmine.createSpy('flush');
    await ackWidgetDoneQueueOnceWritten('{"a":true}', {
      flushPendingWrites: flush,
      hasUnrecoveredPersistFailure: () => false,
      hasDeferredWrites: () => true,
      ack,
    });
    expect(flush).not.toHaveBeenCalled();
    expect(ack).not.toHaveBeenCalled();
  });
});

describe('WidgetEffects - getWidgetListRoute', () => {
  const projects = { work: { id: 'work' } as Project };
  const tags = { errands: { id: 'errands' } as Tag };

  it('should route a project widget to the selected project task list', () => {
    expect(getWidgetListRoute('work', projects, tags)).toBe('project/work/tasks');
  });

  it('should route a tag widget to the selected tag task list', () => {
    expect(getWidgetListRoute('tag:errands', projects, tags)).toBe('tag/errands/tasks');
  });

  it('should leave the current route unchanged when the selected list was deleted', () => {
    expect(getWidgetListRoute('deleted', projects, tags)).toBeNull();
    expect(getWidgetListRoute('tag:deleted', projects, tags)).toBeNull();
    // a project id is never looked up as a tag, nor the other way round
    expect(getWidgetListRoute('errands', projects, tags)).toBeNull();
    expect(getWidgetListRoute('tag:work', projects, tags)).toBeNull();
  });
});

describe('WidgetEffects - pushOnCalendarEventsChange$', () => {
  let events: ReturnType<typeof signal<string[]>>;
  let isApplyingRemoteOps: boolean;
  let pushCurrent: jasmine.Spy;
  let awaitedProviderIds: ReturnType<typeof signal<string[] | undefined>>;

  const setup = (isAndroid: boolean): WidgetEffects => {
    events = signal<string[]>([]);
    awaitedProviderIds = signal<string[] | undefined>(['p1', 'p2']);
    isApplyingRemoteOps = false;
    pushCurrent = jasmine.createSpy('pushCurrent').and.resolveTo(true);
    TestBed.configureTestingModule({
      providers: [
        WidgetEffects,
        provideMockStore(),
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: isAndroid },
        {
          provide: WidgetCalendarEventsService,
          useValue: {
            visibleEvents: events,
            awaitedProviderIds,
          },
        },
        { provide: WidgetDataService, useValue: { pushCurrent } },
        {
          provide: HydrationStateService,
          useValue: { isApplyingRemoteOps: () => isApplyingRemoteOps },
        },
        ...[
          TrackingPresenceService,
          TaskService,
          SnackService,
          SyncTriggerService,
          DataInitStateService,
          Router,
          OperationWriteFlushService,
          OperationCaptureService,
          ANDROID_CAPTURE_INBOX,
        ].map((provide) => ({ provide, useValue: {} })),
      ],
    });
    return TestBed.inject(WidgetEffects);
  };

  const settle = (): void => {
    TestBed.tick();
    tick(500);
  };

  it('pushes when the visible events change', fakeAsync(() => {
    const effects = setup(true);
    const sub = (effects.pushOnCalendarEventsChange$ as Observable<unknown>).subscribe();
    settle();
    pushCurrent.calls.reset();

    events.set(['changed']);
    settle();

    expect(pushCurrent).toHaveBeenCalledTimes(1);
    sub.unsubscribe();
  }));

  it('does not push while remote ops apply', fakeAsync(() => {
    const effects = setup(true);
    const sub = (effects.pushOnCalendarEventsChange$ as Observable<unknown>).subscribe();
    settle();
    pushCurrent.calls.reset();

    isApplyingRemoteOps = true;
    events.set(['changed']);
    settle();

    expect(pushCurrent).not.toHaveBeenCalled();
    sub.unsubscribe();
  }));

  it('pushes once when the wait for a calendar ends', fakeAsync(() => {
    const effects = setup(true);
    const sub = (effects.pushOnCalendarEventsChange$ as Observable<unknown>).subscribe();
    settle();
    pushCurrent.calls.reset();

    awaitedProviderIds.set(['p2']);
    settle();

    expect(pushCurrent).toHaveBeenCalledTimes(1);
    sub.unsubscribe();
  }));

  it('does not exist off Android', () => {
    expect(setup(false).pushOnCalendarEventsChange$).toBeFalse();
  });
});
