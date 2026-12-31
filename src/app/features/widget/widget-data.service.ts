import { computed, inject, Injectable, signal } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import {
  IS_ANDROID_WEB_VIEW,
  IS_ANDROID_WEB_VIEW_TOKEN,
} from '../../util/is-android-web-view';
import { selectStartOfNextDayDiffMs } from '../../root-store/app-state/app-state.selectors';
import { buildWidgetEvents, mergeLastRunEvents } from './build-widget-events';
import { WidgetCalendarEventsService } from './widget-calendar-events.service';
import { androidInterface } from '../android/android-interface';
import { WidgetBridge } from './widget-bridge';
import { WIDGET_DATA_KEY, WidgetData, WidgetEvent } from './widget-data.model';
import { resolveRemoteCurrentTask } from './store/widget.selectors';
import { selectWidgetPushData } from './store/widget-today-extras.selectors';
import { selectTaskEntities } from '../tasks/store/task.selectors';
import { TrackingPresenceService } from '../tracking-presence/tracking-presence.service';
import { Log } from '../../core/log';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';
import { SuperSyncProvider } from '@sp/sync-providers/super-sync';

export class WidgetPushQueue {
  private _pending: Promise<void> = Promise.resolve();

  enqueue(push: () => Promise<boolean>): Promise<boolean> {
    const result = this._pending.then(push);
    this._pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/** The events the app's last run wrote; a calendar's are listed until it has answered. */
interface LastRunEvents {
  eventsByDay: Map<string, WidgetEvent[]>;
  eventsAsOf?: number;
}

/**
 * The server sequence number up to which this device has applied SuperSync
 * changes, or null with another or no provider. The widget works without it, so a
 * failed read must not cost the push. Waits for the provider to load: the first
 * push after a start would otherwise lack the number.
 */
export const getSuperSyncSeq = async (
  providerManager: Pick<
    SyncProviderManager,
    'activeProviderId$' | 'getProviderById' | 'isLocalDataFromOtherTarget'
  >,
): Promise<number | null> => {
  try {
    if (
      (await firstValueFrom(providerManager.activeProviderId$)) !==
      SyncProviderId.SuperSync
    ) {
      return null;
    }
    const provider = await providerManager.getProviderById(SyncProviderId.SuperSync);
    // Right after a switch the tasks here are still those of the other account
    if (!provider || (await providerManager.isLocalDataFromOtherTarget(provider))) {
      return null;
    }
    return await (provider as SuperSyncProvider).getLastServerSeq();
  } catch (e) {
    Log.err('Failed to read the sync position for the widget', e);
    return null;
  }
};

export interface WidgetDoneQueueLease {
  queueJson: string;
  /** iOS revision token; Android's legacy destructive read has no token. */
  acknowledgementToken?: string;
}

/**
 * Pushes the current today-task snapshot to the native store backing the home
 * screen widget (Android: KeyValStore via androidInterface; iOS: App Group
 * UserDefaults via the WidgetBridge Capacitor plugin). Dedupes against the
 * last successfully pushed blob so every trigger path (state change, pause,
 * post-sync) can call it unconditionally. `eventsAsOf` counts only on pause:
 * every calendar poll moves it, and that alone shouldn't redraw the widget.
 */
@Injectable({ providedIn: 'root' })
export class WidgetDataService {
  private _store = inject(Store);
  private _trackingPresence = inject(TrackingPresenceService);
  private _providerManager = inject(SyncProviderManager);
  private _lastPushed: { contentJson: string; eventsAsOf?: number } | null = null;
  // undefined: not read yet; null: no longer needed, or there was nothing to read
  private _lastRunEvents: LastRunEvents | null | undefined;
  private _pushQueue = new WidgetPushQueue();
  private _isAndroid = inject(IS_ANDROID_WEB_VIEW_TOKEN);
  private _calendarEvents = inject(WidgetCalendarEventsService);

  // computed, so that a push for anything else doesn't rebuild the event rows
  private _dayStrs = signal('');
  private _startOfNextDayDiffMs = signal(0);
  private _eventsByDay = computed(() =>
    buildWidgetEvents(
      this._calendarEvents.visibleEvents(),
      this._dayStrs()
        .split(',')
        .map((dayStr) => ({ dayStr })),
      this._startOfNextDayDiffMs(),
    ),
  );

  pushCurrent({ isPause = false }: { isPause?: boolean } = {}): Promise<boolean> {
    return this._pushQueue.enqueue(() => this._pushCurrentNow(isPause));
  }

  private async _pushCurrentNow(isPause: boolean): Promise<boolean> {
    try {
      // Before the state: sync stores this position only after applying the changes
      // up to it, so the state read next contains at least those.
      const syncedSeq = this._isAndroid
        ? await getSuperSyncSeq(this._providerManager)
        : null;
      // Read inside the serialized section so a later trigger always writes a
      // state at least as fresh as the push before it.
      const data = await firstValueFrom(this._store.select(selectWidgetPushData));
      // The selector only knows about local tracking; when nothing is tracked here,
      // fall back to the last-known remote tracking-presence session (SuperSync
      // only) so the widget can still say "tracking on <device>".
      let currentTask = data.currentTask;
      if (!currentTask) {
        const taskEntities = await firstValueFrom(this._store.select(selectTaskEntities));
        currentTask = resolveRemoteCurrentTask(
          this._trackingPresence.remoteSessionView(),
          taskEntities,
        );
      }
      let payload: WidgetData = {
        ...data,
        currentTask,
        ...(syncedSeq !== null && { syncedSeq }),
      };
      // added here, not in the selector: events aren't in the store, and the iOS
      // payload gets none
      if (this._isAndroid) {
        payload = await this._withCalendarEvents(payload);
      }
      const { eventsAsOf, ...content } = payload;
      const contentJson = JSON.stringify(content);
      if (
        contentJson === this._lastPushed?.contentJson &&
        (!isPause || eventsAsOf === this._lastPushed.eventsAsOf)
      ) {
        return true;
      }
      await this._writeSnapshot(JSON.stringify(payload));
      // only remember successful pushes, so a failed one is retried next trigger
      this._lastPushed = { contentJson, eventsAsOf };
      return true;
    } catch (e) {
      Log.err('Failed to push widget data', e);
      return false;
    }
  }

  private async _withCalendarEvents(data: WidgetData): Promise<WidgetData> {
    const days = [data, ...(data.nextDays ?? [])];
    this._dayStrs.set(days.map((d) => d.dayStr).join());
    this._startOfNextDayDiffMs.set(
      await firstValueFrom(this._store.select(selectStartOfNextDayDiffMs)),
    );
    const lastRun = await this._eventsToReuse();
    const awaitedIds = this._calendarEvents.awaitedProviderIds();
    const live = this._eventsByDay();
    const [today, ...next] = lastRun
      ? days.map(({ dayStr }, i) => {
          const lastRunEvents = lastRun.eventsByDay.get(dayStr) ?? [];
          return awaitedIds
            ? mergeLastRunEvents(live[i], lastRunEvents, awaitedIds)
            : lastRunEvents;
        })
      : live;
    const eventsAsOf =
      lastRun && !awaitedIds ? lastRun.eventsAsOf : this._calendarEvents.eventsAsOf();
    // no field for a day without events: native reads a missing one as none
    const addTo = <D extends object>(day: D, events: WidgetEvent[]): D =>
      events.length ? { ...day, events } : day;

    return {
      ...addTo(data, today),
      ...(eventsAsOf === undefined ? {} : { eventsAsOf }),
      ...(data.nextDays
        ? { nextDays: data.nextDays.map((day, i) => addTo(day, next[i])) }
        : {}),
    };
  }

  /**
   * On a cold start the calendars haven't answered yet, and "not known yet" must not
   * become "no events". Read inside the push queue, so no push overwrites the last
   * snapshot before it is read. Once all have answered it is never used again.
   */
  private async _eventsToReuse(): Promise<LastRunEvents | null> {
    if (this._lastRunEvents === undefined) {
      this._lastRunEvents = await this._readLastRunEvents();
    }
    if (this._calendarEvents.awaitedProviderIds()?.length === 0) {
      this._lastRunEvents = null;
    }
    return this._lastRunEvents;
  }

  private async _readLastRunEvents(): Promise<LastRunEvents | null> {
    try {
      const json = await this._readSnapshot();
      if (!json) {
        return null;
      }
      const last = JSON.parse(json) as Partial<WidgetData>;
      const days = [last, ...(last.nextDays ?? [])];
      return {
        eventsByDay: new Map(days.map((d) => [d.dayStr ?? '', d.events ?? []])),
        eventsAsOf: last.eventsAsOf,
      };
    } catch {
      // no error object: a parse error quotes the snapshot, which holds titles
      Log.err('Failed to read the last widget data');
      return null;
    }
  }

  private _readSnapshot(): Promise<string | null> {
    return androidInterface.loadFromDbWrapped(WIDGET_DATA_KEY);
  }

  private async _writeSnapshot(json: string): Promise<void> {
    if (IS_ANDROID_WEB_VIEW) {
      await androidInterface.saveToDbWrapped(WIDGET_DATA_KEY, json);
      androidInterface.updateWidget?.();
    } else {
      await WidgetBridge.setWidgetData({ json });
    }
  }

  /** Read pending iOS widget targets without deleting the native lease. */
  async readDoneQueue(): Promise<WidgetDoneQueueLease | null> {
    if (IS_ANDROID_WEB_VIEW) {
      throw new Error('Android widget queue reads must use the synchronous drain path');
    }
    const { json, token } = await WidgetBridge.readDoneQueue();
    if (!json) {
      return null;
    }
    if (!token) {
      throw new Error('iOS widget queue lease is missing its acknowledgement token');
    }
    return { queueJson: json, acknowledgementToken: token };
  }

  /**
   * Acknowledge an iOS queue lease after the matching task operations and
   * updated native snapshot are durable.
   */
  async acknowledgeDoneQueue(lease: WidgetDoneQueueLease): Promise<void> {
    if (IS_ANDROID_WEB_VIEW) {
      throw new Error('Android widget queues do not support acknowledgement');
    }
    if (!lease.acknowledgementToken) {
      throw new Error('Cannot acknowledge iOS widget queue without a lease token');
    }
    await WidgetBridge.acknowledgeDoneQueue({
      token: lease.acknowledgementToken,
    });
  }
}
