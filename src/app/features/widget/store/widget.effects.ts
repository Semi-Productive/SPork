import { inject, Injectable, Injector } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { createEffect } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import { combineLatest, defer, firstValueFrom, merge, of } from 'rxjs';
import {
  concatMap,
  debounceTime,
  filter,
  first,
  map,
  pairwise,
  startWith,
  switchMap,
  tap,
} from 'rxjs/operators';
import {
  IS_ANDROID_WEB_VIEW,
  IS_ANDROID_WEB_VIEW_TOKEN,
} from '../../../util/is-android-web-view';
import { WidgetCalendarEventsService } from '../widget-calendar-events.service';
import { IS_IOS_NATIVE } from '../../../util/is-native-platform';
import { androidInterface } from '../../android/android-interface';
import { iosInterface } from '../../ios/ios-interface';
import { WidgetDataService, WidgetDoneQueueLease } from '../widget-data.service';
import { TrackingPresenceService } from '../../tracking-presence/tracking-presence.service';
import { TaskService } from '../../tasks/task.service';
import { SnackService } from '../../../core/snack/snack.service';
import { Log } from '../../../core/log';
import { T } from '../../../t.const';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { waitUntilOutsideSyncWindow } from '../../../util/wait-until-outside-sync-window';
import { selectWidgetPushData } from './widget-today-extras.selectors';
import { selectTaskEntities } from '../../tasks/store/task.selectors';
import { Dictionary } from '@ngrx/entity';
import { Task } from '../../tasks/task.model';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { selectProjectFeatureState } from '../../project/store/project.selectors';
import { selectTagFeatureState } from '../../tag/store/tag.reducer';
import { Tag } from '../../tag/tag.model';
import { Project } from '../../project/project.model';
import { Router } from '@angular/router';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { OperationCaptureService } from '../../../op-log/capture/operation-capture.service';
import { getDeferredActions } from '../../../op-log/capture/operation-capture.meta-reducer';
import { SyncProviderManager } from '../../../op-log/sync-providers/provider-manager.service';
import { OperationLogEffects } from '../../../op-log/capture/operation-log.effects';
import {
  ANDROID_CAPTURE_INBOX,
  readPendingCaptureIds,
} from '../../android/android-capture-import.service';

/**
 * Whether the current platform has a native home screen widget wired to the
 * `widget_data` contract (Android legacy-bridge WebView or iOS Capacitor).
 */
export const IS_WIDGET_PLATFORM = IS_ANDROID_WEB_VIEW || IS_IOS_NATIVE;

const parseDoneTargets = (
  queueJson: string,
  isLogged = true,
): Record<string, unknown> => {
  let targets: unknown;
  try {
    targets = JSON.parse(queueJson);
  } catch (e) {
    if (isLogged) Log.err('Failed to parse widget done queue', e);
    return {};
  }
  if (typeof targets !== 'object' || targets === null || Array.isArray(targets)) {
    return {};
  }
  return targets as Record<string, unknown>;
};

/**
 * Decides which queued widget checkbox taps become setDone()/setUnDone() calls.
 * The queue is a last-wins map `{taskId: targetIsDone}`; missing tasks (deleted
 * since the tap) and tasks already in the target state are skipped so stale
 * queue entries never produce redundant update ops. Exported for direct
 * testing — the effect itself is gated by IS_WIDGET_PLATFORM.
 */
export const getTaskDoneChangesToApply = (
  queueJson: string,
  taskEntities: Dictionary<Task>,
  previousQueue?: string,
): { id: string; isDone: boolean }[] => {
  const targets = parseDoneTargets(queueJson);
  const previous = previousQueue ? parseDoneTargets(previousQueue) : undefined;
  return Object.entries(targets)
    .filter(([id, isDone]) => {
      const task = taskEntities[id];
      return (
        typeof isDone === 'boolean' &&
        !!task &&
        task.isDone !== isDone &&
        previous?.[id] !== isDone
      );
    })
    .map(([id, isDone]) => ({ id, isDone: isDone as boolean }));
};

/**
 * The targets of a native queue read that an Android drain delivers: it
 * applies or skips those, then acknowledges them. A target whose task does
 * not exist yet but whose widget quick add is still in the capture inbox is
 * held, neither applied nor acknowledged: the import creates the task with
 * the capture id, then requests a drain, which applies the tap as its own
 * setDone. Every other target is delivered as before, one for a deleted task
 * included, so an entry never outlives both its capture and its task.
 * `readCaptureIds` runs only if a target's task is missing; null (an
 * unreadable inbox) holds all of those for a later drain.
 */
export const getDeliverableDoneTargets = (
  queueJson: string,
  taskEntities: Dictionary<Task>,
  readCaptureIds: () => ReadonlySet<string> | null,
): string => {
  // getTaskDoneChangesToApply parses the same read and logs if it cannot.
  const targets = parseDoneTargets(queueJson, false);
  const missingIds = Object.keys(targets).filter((id) => !taskEntities[id]);
  if (missingIds.length === 0) {
    return queueJson;
  }
  const pendingCaptureIds = readCaptureIds();
  const heldIds = new Set(
    missingIds.filter((id) => !pendingCaptureIds || pendingCaptureIds.has(id)),
  );
  if (heldIds.size === 0) {
    return queueJson;
  }
  return JSON.stringify(
    Object.fromEntries(Object.entries(targets).filter(([id]) => !heldIds.has(id))),
  );
};

interface DrainWidgetDoneQueueDependencies {
  readQueue: () => Promise<WidgetDoneQueueLease | null>;
  readTaskEntities: () => Promise<Dictionary<Task>>;
  setDone: (taskId: string) => void;
  setUnDone: (taskId: string) => void;
  flushPendingWrites: () => Promise<void>;
  hasUnrecoveredPersistFailure: () => boolean;
  isInSyncWindow: () => boolean;
  waitUntilOutsideSyncWindow: () => Promise<void>;
  pushSnapshot: () => Promise<boolean>;
  acknowledgeQueue: (lease: WidgetDoneQueueLease) => Promise<void>;
}

/**
 * Applies a leased native queue snapshot and acknowledges it only after every
 * emitted task operation is durable and the updated native snapshot is saved.
 * Reading task entities after the native bridge returns prevents the async
 * handoff from making the no-op decision on stale state.
 */
export const drainWidgetDoneQueue = async (
  dependencies: DrainWidgetDoneQueueDependencies,
): Promise<number> => {
  await dependencies.waitUntilOutsideSyncWindow();
  const lease = await dependencies.readQueue();
  if (!lease) {
    return 0;
  }

  let taskEntities: Dictionary<Task>;
  do {
    await dependencies.waitUntilOutsideSyncWindow();
    taskEntities = await dependencies.readTaskEntities();
  } while (dependencies.isInSyncWindow());

  // A swallowed write failure leaves live NgRx state ahead of the durable
  // op-log. Even a target that now looks like a no-op is unsafe to acknowledge:
  // reload must first restore durable state, then the retained lease can retry.
  if (dependencies.hasUnrecoveredPersistFailure()) {
    throw new Error('Cannot drain widget queue after an op-log persistence failure');
  }

  const changes = getTaskDoneChangesToApply(lease.queueJson, taskEntities);
  for (const change of changes) {
    if (change.isDone) {
      dependencies.setDone(change.id);
    } else {
      dependencies.setUnDone(change.id);
    }
  }

  if (changes.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  await dependencies.flushPendingWrites();
  if (dependencies.hasUnrecoveredPersistFailure()) {
    throw new Error('Widget task operation failed to persist');
  }
  if (!(await dependencies.pushSnapshot())) {
    throw new Error('Failed to persist widget snapshot after draining done queue');
  }
  await dependencies.acknowledgeQueue(lease);
  return changes.length;
};

export type WidgetDoneAckDeps = {
  flushPendingWrites: () => Promise<void>;
  hasUnrecoveredPersistFailure: () => boolean;
  hasDeferredWrites: () => boolean;
  ack: (queueJson: string) => void;
};

/**
 * Removes drained taps from the native queue only once their ops are in the op
 * log. A WebView that Android has frozen applies a tap in memory but cannot
 * write it, and the process may be killed before it can
 * (docs/plans/2026-10-30-narrow-mobile-background-sync.md § 17). Taps left in
 * the queue are read again by the next drain, which skips the ones whose task
 * already has the target state.
 */
export const ackWidgetDoneQueueOnceWritten = async (
  queueJson: string,
  deps: WidgetDoneAckDeps,
): Promise<void> => {
  try {
    if (deps.hasDeferredWrites()) return;
    await deps.flushPendingWrites();
  } catch (e) {
    Log.err('Widget done queue kept: op writes did not finish', e);
    return;
  }
  // The flush also resolves after a failed write; such a change exists only in
  // memory and is gone after the reload the user is asked for.
  if (deps.hasUnrecoveredPersistFailure()) {
    Log.err('Widget done queue kept: an op write failed');
    return;
  }
  deps.ack(queueJson);
};

/** Marks a queued widget open request as a tag; a bare id is a project. */
const WIDGET_TAG_KEY_PREFIX = 'tag:';

/**
 * The route a project or tag widget tap opens, from the key native queued
 * (`TaskListWidgetProvider` / `WidgetSource` in Kotlin), or null when the list
 * is gone so the current route stays.
 */
export const getWidgetListRoute = (
  key: string,
  projects: Dictionary<Project>,
  tags: Dictionary<Tag>,
): string | null => {
  if (key.startsWith(WIDGET_TAG_KEY_PREFIX)) {
    const tagId = key.slice(WIDGET_TAG_KEY_PREFIX.length);
    return tags[tagId] ? `tag/${tagId}/tasks` : null;
  }
  return projects[key] ? `project/${key}/tasks` : null;
};

@Injectable()
export class WidgetEffects {
  private _store = inject(Store);
  private _injector = inject(Injector);
  private _widgetDataService = inject(WidgetDataService);
  private _widgetCalendarEvents = inject(WidgetCalendarEventsService);
  private _trackingPresence = inject(TrackingPresenceService);
  private _taskService = inject(TaskService);
  private _snackService = inject(SnackService);
  private _hydrationState = inject(HydrationStateService);
  private _syncTriggerService = inject(SyncTriggerService);
  private _dataInitState = inject(DataInitStateService);
  private _router = inject(Router);
  private _opWriteFlush = inject(OperationWriteFlushService);
  private _opCapture = inject(OperationCaptureService);
  private _captureInbox = inject(ANDROID_CAPTURE_INBOX);
  // Targets already delivered to this running app, until the native queue is acknowledged.
  private _unacknowledgedQueue?: { json: string; ack: (json: string) => void };

  // The selector emission is only a change trigger; pushCurrent() re-reads the
  // store at push time (fresher than debounce-stale data) and dedupes itself.
  pushOnStateChange$ =
    IS_WIDGET_PLATFORM &&
    createEffect(
      () =>
        this._store.select(selectWidgetPushData).pipe(
          filter(() => !this._hydrationState.isApplyingRemoteOps()),
          debounceTime(500),
          tap(() => this._widgetDataService.pushCurrent()),
        ),
      { dispatch: false },
    );

  // Remote tracking-presence (SuperSync only) lives in a service signal, not the
  // store, so store-selector emissions never fire for it — this is its own
  // trigger for the widget's currentTask fallback.
  pushOnRemoteSessionChange$ =
    IS_WIDGET_PLATFORM &&
    createEffect(
      () =>
        toObservable(this._trackingPresence.remoteSessionView, {
          injector: this._injector,
        }).pipe(
          filter(() => !this._hydrationState.isApplyingRemoteOps()),
          debounceTime(500),
          tap(() => this._widgetDataService.pushCurrent()),
        ),
      { dispatch: false },
    );

  // Calendar events live in the holder's signal, not the store. Android only, as is
  // the holder; the token rather than the constant lets the spec run it. A calendar
  // leaving the cold-start wait pushes too: until then its last run's events are listed.
  pushOnCalendarEventsChange$ =
    inject(IS_ANDROID_WEB_VIEW_TOKEN) &&
    createEffect(
      () =>
        merge(
          toObservable(this._widgetCalendarEvents.visibleEvents, {
            injector: this._injector,
          }),
          toObservable(this._widgetCalendarEvents.awaitedProviderIds, {
            injector: this._injector,
          }),
        ).pipe(
          filter(() => !this._hydrationState.isApplyingRemoteOps()),
          debounceTime(500),
          tap(() => this._widgetDataService.pushCurrent()),
        ),
      { dispatch: false },
    );

  // The guard above drops ALL emissions while remote ops are applied and nothing
  // re-emits afterwards, so without this the widget would miss synced changes
  // until the next local edit. Push once whenever the sync window closes.
  pushOnSyncWindowEnd$ =
    IS_WIDGET_PLATFORM &&
    createEffect(
      () =>
        this._hydrationState.isInSyncWindow$.pipe(
          pairwise(),
          filter(([wasInWindow, isInWindow]) => wasInWindow && !isInWindow),
          tap(() => this._widgetDataService.pushCurrent()),
        ),
      { dispatch: false },
    );

  // A new login: the background worker reads that account from now on, and must not
  // lay its changes over a snapshot of the tasks synced with the previous one.
  pushOnSyncAccountChange$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        this._dataInitState.isAllDataLoadedInitially$.pipe(
          first(),
          switchMap(
            () => this._injector.get(SyncProviderManager).currentProviderPrivateCfg$,
          ),
          filter(() => !this._hydrationState.isApplyingRemoteOps()),
          tap(() => this._widgetDataService.pushCurrent()),
        ),
      { dispatch: false },
    );

  // Last chance to hand the freshest state to the widget before the WebView may
  // be frozen or killed in the background — deliberately not debounced. On iOS
  // the App Group write is fast enough to fit the background grace period
  // alongside the op-log flush in main.ts.
  pushOnPause$ =
    IS_WIDGET_PLATFORM &&
    createEffect(
      () =>
        (IS_ANDROID_WEB_VIEW ? androidInterface.onPause$ : iosInterface.onPause$).pipe(
          tap(() => this._widgetDataService.pushCurrent({ isPause: true })),
        ),
      { dispatch: false },
    );

  // Android: cold start by startWith (the native onResume call runs before this
  // bundle defines onResume$ and is dropped), background→foreground by onResume$,
  // taps while the app is alive by the contentless native drain signal. A deferred
  // drain retries the ack for taps already applied in memory.
  drainWidgetDoneQueue$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        merge(
          androidInterface.onResume$,
          androidInterface.onWidgetDoneDrainRequest$,
          defer(() => this._injector.get(OperationLogEffects).deferredDrainSettled$).pipe(
            filter(() => !!this._unacknowledgedQueue),
          ),
        ).pipe(
          startWith(undefined),
          concatMap(() =>
            this._dataInitState.isAllDataLoadedInitially$.pipe(
              first(),
              switchMap(() => this._store.select(selectTaskEntities).pipe(first())),
            ),
          ),
          tap((taskEntities) => this._applyDoneQueue(taskEntities)),
          // A stalled write may delay acknowledgement, but later taps can still apply.
          concatMap(() => this._ackDoneQueue()),
        ),
      { dispatch: false },
    );

  // iOS: appStateChange fires on transitions only — never at cold start — so an
  // initial emission stands in for the missing first resume; taps while the app is
  // foregrounded apply on the next resume (no LocalBroadcast equivalent). The lease
  // is acknowledged only after the ops and the updated snapshot are durable.
  drainIosWidgetDoneQueue$ =
    IS_IOS_NATIVE &&
    createEffect(
      () =>
        merge(of(undefined), iosInterface.onResume$).pipe(
          concatMap(() =>
            this._syncTriggerService.afterInitialSyncDoneStrict$.pipe(
              first(),
              switchMap(() => this._drainIosDoneQueue()),
            ),
          ),
        ),
      { dispatch: false },
    );

  drainWidgetProjectOpenQueue$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        androidInterface.onWidgetProjectOpenDrainRequest$.pipe(
          tap(() => {
            const projectId = androidInterface.getWidgetProjectToOpen?.();
            if (projectId) {
              androidInterface.onWidgetProjectOpen$.next(projectId);
            }
          }),
        ),
      { dispatch: false },
    );

  openWidgetProject$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        androidInterface.onWidgetProjectOpen$.pipe(
          concatMap((key) =>
            this._dataInitState.isAllDataLoadedInitially$.pipe(
              first(),
              switchMap(() =>
                combineLatest([
                  this._store.select(selectProjectFeatureState),
                  this._store.select(selectTagFeatureState),
                ]).pipe(
                  first(),
                  map(([projectState, tagState]) =>
                    getWidgetListRoute(key, projectState.entities, tagState.entities),
                  ),
                ),
              ),
            ),
          ),
          filter((route): route is string => route !== null),
          tap((route) => this._router.navigate([route])),
        ),
      { dispatch: false },
    );

  private async _drainIosDoneQueue(): Promise<void> {
    let changeCount: number;
    try {
      changeCount = await drainWidgetDoneQueue({
        readQueue: () => this._widgetDataService.readDoneQueue(),
        readTaskEntities: () =>
          firstValueFrom(this._store.select(selectTaskEntities).pipe(first())),
        setDone: (taskId) => this._taskService.setDone(taskId),
        setUnDone: (taskId) => this._taskService.setUnDone(taskId),
        flushPendingWrites: () => this._opWriteFlush.flushPendingWrites(),
        hasUnrecoveredPersistFailure: () =>
          this._opCapture.hasUnrecoveredPersistFailure(),
        isInSyncWindow: () => this._hydrationState.isInSyncWindow(),
        waitUntilOutsideSyncWindow: () =>
          waitUntilOutsideSyncWindow(() => this._hydrationState.isInSyncWindow()),
        pushSnapshot: () => this._widgetDataService.pushCurrent(),
        acknowledgeQueue: (lease) => this._widgetDataService.acknowledgeDoneQueue(lease),
      });
    } catch (e) {
      Log.err('Failed to drain widget done queue', e);
      return;
    }
    this._notifyTasksUpdated(changeCount);
  }

  private _applyDoneQueue(taskEntities: Dictionary<Task>): void {
    const ack = androidInterface.ackWidgetDoneQueue?.bind(androidInterface);
    // A native shell without ack (legacy online-mode APK) only has get-and-clear.
    const queueJson = ack
      ? androidInterface.peekWidgetDoneQueue?.()
      : androidInterface.getWidgetDoneQueue?.();
    if (!queueJson) {
      return;
    }
    // A tap on a quick add waits for the import that creates its task.
    const deliveredJson = getDeliverableDoneTargets(queueJson, taskEntities, () =>
      readPendingCaptureIds(this._captureInbox),
    );
    const changes = getTaskDoneChangesToApply(
      deliveredJson,
      taskEntities,
      this._unacknowledgedQueue?.json,
    );
    // Only delivered targets count as handed over: a held one must apply later.
    if (ack) this._unacknowledgedQueue = { json: deliveredJson, ack };
    for (const change of changes) {
      if (change.isDone) {
        this._taskService.setDone(change.id);
      } else {
        this._taskService.setUnDone(change.id);
      }
    }
    this._notifyTasksUpdated(changes.length);
  }

  private _notifyTasksUpdated(count: number): void {
    Log.log('Drained widget done queue', { changeCount: count });
    if (count > 0) {
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.F.ANDROID.WIDGET_TASKS_UPDATED,
        translateParams: { count },
      });
    }
  }

  private async _ackDoneQueue(): Promise<void> {
    const read = this._unacknowledgedQueue;
    if (!read) return;
    await ackWidgetDoneQueueOnceWritten(read.json, {
      flushPendingWrites: () => this._opWriteFlush.flushPendingWrites(),
      hasUnrecoveredPersistFailure: () => this._opCapture.hasUnrecoveredPersistFailure(),
      hasDeferredWrites: () => getDeferredActions().length > 0,
      ack: (json) => {
        // A tap can change the target and change it back during the same flush.
        if (this._unacknowledgedQueue !== read) return;
        read.ack(json);
        this._unacknowledgedQueue = undefined;
      },
    });
  }
}
