import { inject, Injectable, Injector } from '@angular/core';
import { createEffect } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import { Dictionary } from '@ngrx/entity';
import { firstValueFrom, Observable } from 'rxjs';
import { exhaustMap, first, startWith, switchMap } from 'rxjs/operators';
import { IS_ANDROID_WEB_VIEW } from '../../../util/is-android-web-view';
import { androidInterface } from '../../android/android-interface';
import { WidgetDataService } from '../widget-data.service';
import { SimpleCounterService } from '../../simple-counter/simple-counter.service';
import { selectSimpleCounterEntities } from '../../simple-counter/store/simple-counter.reducer';
import { SnackService } from '../../../core/snack/snack.service';
import { Log } from '../../../core/log';
import { T } from '../../../t.const';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { OperationCaptureService } from '../../../op-log/capture/operation-capture.service';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { SimpleCounter } from '../../simple-counter/simple-counter.model';
import { isSimpleCompletionHabit } from '../../simple-counter/habit-rules.util';
import { isDBDateStr } from '../../../util/get-db-date-str';
import { waitUntilOutsideSyncWindow } from '../../../util/wait-until-outside-sync-window';

/**
 * Applies habit ticks queued by the Android home-screen widget.
 *
 * STOPGAP (design R11): ticks are applied only at cold start (after the first sync)
 * and on resume (once the resume sync window has closed), never on the widget's
 * "drain now" signal, so a late-delivered signal cannot beat edits made elsewhere.
 * Keep everything about this in this one file so it is easy to remove once sync
 * improves. See .agents/planning/spork-widget/design/detailed-design.md §4.4.
 */

export interface HabitTick {
  id: string;
  dayStr: string;
  newVal: 0 | 1;
}

const parseQueue = (json: string | null | undefined): Record<string, unknown> | null => {
  if (!json) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/**
 * Pure core of the drain: which queued ticks change a habit.
 *
 * Skipped (and, by the caller, still acknowledged): unparseable keys, invalid days,
 * non-boolean targets, deleted or disabled habits, habits that are not simple
 * completions, and no-ops. A tick on a day the habit is no longer scheduled for is
 * still applied: the user did tick it.
 *
 * `deliveredJson` is the last read that was delivered but not yet acknowledged. A
 * target it already holds is not applied again, so a drain that applied ticks but
 * failed before acknowledging cannot overwrite a later un-tick made in the app.
 */
export const getHabitTicksToApply = (
  queueJson: string | null | undefined,
  counters: Dictionary<SimpleCounter>,
  deliveredJson?: string | null,
): HabitTick[] => {
  const queue = parseQueue(queueJson);
  if (!queue) {
    return [];
  }
  const delivered = parseQueue(deliveredJson) ?? {};
  const ticks: HabitTick[] = [];
  for (const [key, target] of Object.entries(queue)) {
    if (typeof target !== 'boolean') {
      continue;
    }
    const sep = key.lastIndexOf('|');
    if (sep <= 0) {
      continue;
    }
    const id = key.slice(0, sep);
    const dayStr = key.slice(sep + 1);
    if (!isDBDateStr(dayStr)) {
      continue;
    }
    const counter = counters[id];
    if (!counter || !counter.isEnabled || !isSimpleCompletionHabit(counter)) {
      continue;
    }
    if (delivered[key] === target) {
      continue;
    }
    const isDone = (counter.countOnDay?.[dayStr] ?? 0) > 0;
    if (isDone === target) {
      continue;
    }
    ticks.push({ id, dayStr, newVal: target ? 1 : 0 });
  }
  return ticks;
};

export interface WidgetHabitDrainDeps {
  peekQueue: () => string | null | undefined;
  readCounters: () => Promise<Dictionary<SimpleCounter>>;
  setCounterForDate: (id: string, date: string, newVal: number) => void;
  flushPendingWrites: () => Promise<void>;
  hasUnrecoveredPersistFailure: () => boolean;
  isInSyncWindow: () => boolean;
  waitUntilOutsideSyncWindow: () => Promise<void>;
  pushSnapshot: () => Promise<boolean>;
  acknowledgeQueue: (readJson: string) => void;
}

/** The last read this process applied but could not acknowledge yet. */
export interface WidgetHabitDrainState {
  deliveredJson?: string;
}

/**
 * Applies the queued habit ticks and acknowledges the read, returning how many
 * habits changed. An empty queue returns before any waiting. The queue is read
 * only once the sync window is closed, and acknowledged only after the ops are
 * durable and the snapshot (which now holds the ticks) is pushed.
 */
export const drainWidgetHabitQueue = async (
  deps: WidgetHabitDrainDeps,
  state: WidgetHabitDrainState,
): Promise<number> => {
  if (!deps.peekQueue()) {
    return 0;
  }
  await deps.waitUntilOutsideSyncWindow();
  const queueJson = deps.peekQueue();
  if (!queueJson) {
    return 0;
  }

  let counters: Dictionary<SimpleCounter>;
  do {
    await deps.waitUntilOutsideSyncWindow();
    counters = await deps.readCounters();
  } while (deps.isInSyncWindow());

  if (deps.hasUnrecoveredPersistFailure()) {
    throw new Error(
      'Cannot drain widget habit queue after an op-log persistence failure',
    );
  }

  const ticks = getHabitTicksToApply(queueJson, counters, state.deliveredJson);
  for (const tick of ticks) {
    deps.setCounterForDate(tick.id, tick.dayStr, tick.newVal);
  }
  state.deliveredJson = queueJson;

  await deps.flushPendingWrites();
  if (deps.hasUnrecoveredPersistFailure()) {
    throw new Error('Widget habit operation failed to persist');
  }
  if (!(await deps.pushSnapshot())) {
    throw new Error('Failed to persist widget snapshot after draining habit queue');
  }
  deps.acknowledgeQueue(queueJson);
  state.deliveredJson = undefined;
  return ticks.length;
};

/**
 * When the queue is drained: once at cold start, after `coldStartReady$` (the first
 * sync), then on each resume, after `resumeReady$`. exhaustMap: a resume during a drain
 * (including one replayed at subscription) is covered by that drain's read, so it
 * starts no second drain.
 */
export const habitDrainTrigger$ = (
  resume$: Observable<unknown>,
  coldStartReady$: Observable<unknown>,
  resumeReady$: Observable<unknown>,
  drain: () => Promise<void>,
): Observable<void> =>
  resume$.pipe(
    startWith(undefined),
    exhaustMap((_, index) =>
      (index === 0 ? coldStartReady$ : resumeReady$).pipe(
        first(),
        switchMap(() => drain()),
      ),
    ),
  );

@Injectable()
export class WidgetHabitEffects {
  private _store = inject(Store);
  private _injector = inject(Injector);
  private _widgetDataService = inject(WidgetDataService);
  private _counterService = inject(SimpleCounterService);
  private _snackService = inject(SnackService);
  private _hydrationState = inject(HydrationStateService);
  private _opWriteFlush = inject(OperationWriteFlushService);
  private _opCapture = inject(OperationCaptureService);
  private _syncTriggerService = inject(SyncTriggerService);
  private _dataInitState = inject(DataInitStateService);
  private _drainState: WidgetHabitDrainState = {};

  // Cold start (after the first sync) and resume only; never the widget's "drain now"
  // signal (see the header comment).
  drainWidgetHabitQueue$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        habitDrainTrigger$(
          androidInterface.onResume$,
          this._syncTriggerService.afterInitialSyncDoneStrict$,
          this._dataInitState.isAllDataLoadedInitially$,
          () => this._drain(),
        ),
      { dispatch: false },
    );

  private async _drain(): Promise<void> {
    try {
      const count = await drainWidgetHabitQueue(
        {
          peekQueue: () => androidInterface.peekWidgetHabitQueue?.(),
          readCounters: () =>
            firstValueFrom(this._store.select(selectSimpleCounterEntities)),
          setCounterForDate: (id, date, newVal) =>
            this._counterService.setCounterForDate(id, date, newVal),
          flushPendingWrites: () => this._opWriteFlush.flushPendingWrites(),
          hasUnrecoveredPersistFailure: () =>
            this._opCapture.hasUnrecoveredPersistFailure(),
          isInSyncWindow: () => this._hydrationState.isInSyncWindow(),
          waitUntilOutsideSyncWindow: () =>
            waitUntilOutsideSyncWindow(() => this._hydrationState.isInSyncWindow()),
          pushSnapshot: () => this._widgetDataService.pushCurrent(),
          acknowledgeQueue: (json) => androidInterface.ackWidgetHabitQueue?.(json),
        },
        this._drainState,
      );
      Log.log('Drained widget habit queue', { changeCount: count });
      if (count > 0) {
        this._snackService.open({
          type: 'SUCCESS',
          msg: T.F.ANDROID.WIDGET_HABITS_UPDATED,
          translateParams: { count },
        });
      }
    } catch (e) {
      Log.err('Failed to drain widget habit queue', e);
    }
  }
}
