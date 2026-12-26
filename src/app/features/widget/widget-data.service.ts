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
 * post-sync) can call it unconditionally.
 */
@Injectable({ providedIn: 'root' })
export class WidgetDataService {
  private _store = inject(Store);
  private _trackingPresence = inject(TrackingPresenceService);
  private _lastPushedJson: string | null = null;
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

  pushCurrent(): Promise<boolean> {
    return this._pushQueue.enqueue(() => this._pushCurrentNow());
  }

  private async _pushCurrentNow(): Promise<boolean> {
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
      const json = JSON.stringify(payload);
      if (json === this._lastPushedJson) {
        return true;
      }
      await this._writeSnapshot(json);
      // only remember successful pushes, so a failed one is retried next trigger
      this._lastPushedJson = json;
      return true;
    } catch (e) {
      Log.err('Failed to push widget data', e);
      return false;
    }
  }

  private async _withCalendarEvents(data: WidgetData): Promise<WidgetData> {
    this._dayStrs.set([data, ...(data.nextDays ?? [])].map((d) => d.dayStr).join());
    this._startOfNextDayDiffMs.set(
      await firstValueFrom(this._store.select(selectStartOfNextDayDiffMs)),
    );
    const [today, ...next] = this._eventsByDay();
    // no field for a day without events: native reads a missing one as none
    const addTo = <D extends object>(day: D, events: WidgetEvent[]): D =>
      events.length ? { ...day, events } : day;

    return {
      ...addTo(data, today),
      ...(data.nextDays
        ? { nextDays: data.nextDays.map((day, i) => addTo(day, next[i])) }
        : {}),
    };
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
