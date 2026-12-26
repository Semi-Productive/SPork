import { computed, inject, Injectable, signal } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import {
  IS_ANDROID_WEB_VIEW,
  IS_ANDROID_WEB_VIEW_TOKEN,
} from '../../util/is-android-web-view';
import { selectStartOfNextDayDiffMs } from '../../root-store/app-state/app-state.selectors';
import { buildWidgetEvents } from './build-widget-events';
import { WidgetCalendarEventsService } from './widget-calendar-events.service';
import { androidInterface } from '../android/android-interface';
import { WidgetBridge } from './widget-bridge';
import { WIDGET_DATA_KEY, WidgetData, WidgetEvent } from './widget-data.model';
import { resolveRemoteCurrentTask } from './store/widget.selectors';
import { selectWidgetPushData } from './store/widget-today-extras.selectors';
import { selectTaskEntities } from '../tasks/store/task.selectors';
import { TrackingPresenceService } from '../tracking-presence/tracking-presence.service';
import { Log } from '../../core/log';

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

/** The events the app's last run wrote, listed until the calendars have answered. */
interface LastRunEvents {
  eventsByDay: Map<string, WidgetEvent[]>;
  eventsAsOf?: number;
}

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
  private _lastPushed: { contentJson: string; eventsAsOf?: number } | null = null;
  // undefined: not read yet; null: no longer needed, or there was nothing to read
  private _lastRunEvents: LastRunEvents | null | undefined;
  private _lastTimingLogAt = 0;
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
    return this._pushQueue.enqueue(async () => {
      const startedAt = performance.now();
      const isPushed = await this._pushCurrentNow(isPause);
      this._logDuration(performance.now() - startedAt);
      return isPushed;
    });
  }

  // temporary, for phone check 7: dropped before PR 1 is marked ready
  private _logDuration(ms: number): void {
    if (Date.now() - this._lastTimingLogAt < 60 * 1000) {
      return;
    }
    this._lastTimingLogAt = Date.now();
    Log.verbose('Widget push ms', Math.round(ms));
  }

  private async _pushCurrentNow(isPause: boolean): Promise<boolean> {
    try {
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
      let payload: WidgetData = { ...data, currentTask };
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
    const [today, ...next] = lastRun
      ? days.map((d) => lastRun.eventsByDay.get(d.dayStr) ?? [])
      : this._eventsByDay();
    const eventsAsOf = lastRun ? lastRun.eventsAsOf : this._calendarEvents.eventsAsOf();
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
   * snapshot before it is read. Once they have answered it is never used again.
   */
  private async _eventsToReuse(): Promise<LastRunEvents | null> {
    if (this._lastRunEvents === undefined) {
      this._lastRunEvents = await this._readLastRunEvents();
    }
    if (this._calendarEvents.haveExpectedProvidersDelivered()) {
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
