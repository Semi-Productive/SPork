import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  InjectionToken,
  Injector,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { interval, Observable } from 'rxjs';
import { filter, takeWhile } from 'rxjs/operators';
import { Log } from '../../core/log';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../util/is-android-web-view';
import { androidInterface } from '../android/android-interface';
import { CalendarIntegrationEvent } from '../calendar-integration/calendar-integration.model';
import { CalendarIntegrationService } from '../calendar-integration/calendar-integration.service';
import { getVisibleCalendarEvents } from '../calendar-integration/get-visible-calendar-events';
import { HiddenCalendarProvidersService } from '../calendar-integration/hidden-calendar-providers.service';

/** Emits when the Android app comes to the foreground; replays the last time. */
export const ANDROID_RESUME$ = new InjectionToken<Observable<void>>('ANDROID_RESUME$', {
  providedIn: 'root',
  factory: () => androidInterface.onResume$,
});

// How long the app is on screen before the widget stops waiting for the calendars
// that answered before to answer again.
const MAX_VISIBLE_WAIT_SECONDS = 2 * 60;

// each poll returns new objects, so only the content tells whether anything changed
const isSameContent = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * The calendar events the Android widget lists: those of every calendar the app
 * shows, held from `start()` for the app's life, and fetched again on resume when a
 * poll is overdue. Does nothing on other platforms.
 */
@Injectable({ providedIn: 'root' })
export class WidgetCalendarEventsService {
  private _isAndroid = inject(IS_ANDROID_WEB_VIEW_TOKEN);
  private _injector = inject(Injector);
  private _destroyRef = inject(DestroyRef);
  private _hiddenCalendarProviders = inject(HiddenCalendarProvidersService);
  private _events = signal<CalendarIntegrationEvent[]>([], { equal: isSameContent });
  private _calendar = signal<CalendarIntegrationService | undefined>(undefined);
  private _visibleSeconds = signal(0);

  /** The oldest of the calendars' last successful fetches; none without a calendar. */
  readonly eventsAsOf = computed(() => this._calendar()?.oldestSuccessfulFetchAt());
  /**
   * The shown calendars that worked before and haven't answered yet this session;
   * none after 2 minutes on screen. Undefined while the calendars aren't known.
   */
  readonly awaitedProviderIds = computed<string[] | undefined>(
    () => {
      if (this._visibleSeconds() >= MAX_VISIBLE_WAIT_SECONDS) {
        return [];
      }
      const hiddenIds = this._hiddenCalendarProviders.hiddenProviderIds();
      return this._calendar()
        ?.unansweredProviderIds()
        ?.filter((id) => !hiddenIds.includes(id));
    },
    { equal: isSameContent },
  );

  readonly visibleEvents = computed(
    () =>
      getVisibleCalendarEvents(
        this._events(),
        this._hiddenCalendarProviders.hiddenProviderIds(),
      ),
    { equal: isSameContent },
  );

  start(): void {
    if (!this._isAndroid) {
      return;
    }
    // looked up here so that other platforms never create it for the widget
    const calendar = this._injector.get(CalendarIntegrationService);
    calendar.calendarEvents$.pipe(takeUntilDestroyed(this._destroyRef)).subscribe({
      next: (entries) => this._events.set(entries.flatMap((entry) => entry.items)),
      error: () => Log.err('Widget calendar events stream failed'),
    });
    // after the subscription, so that cached events are there first
    this._calendar.set(calendar);
    this._refreshOnResume(calendar);
    this._countVisibleTime();
  }

  // Seconds on screen add up across visits. Independent of the events stream, so
  // the wait also ends when no calendar can be fetched (a plugin not registered).
  private _countVisibleTime(): void {
    interval(1000)
      .pipe(
        filter(() => document.visibilityState === 'visible'),
        takeWhile(() => this._visibleSeconds() < MAX_VISIBLE_WAIT_SECONDS),
        takeUntilDestroyed(this._destroyRef),
      )
      .subscribe(() => this._visibleSeconds.update((seconds) => seconds + 1));
  }

  private _refreshOnResume(calendar: CalendarIntegrationService): void {
    // A value replayed while subscribing is the start of the app, when the
    // subscription above fetches anyway. Not `skip(1)`: often nothing is replayed.
    let isSubscribing = true;
    this._injector
      .get(ANDROID_RESUME$)
      .pipe(
        filter(() => !isSubscribing),
        takeUntilDestroyed(this._destroyRef),
      )
      .subscribe(() => {
        // No stamp counts as overdue. Without a calendar the trigger does nothing.
        const fetchedAt = calendar.oldestSuccessfulFetchAt();
        if (
          fetchedAt === undefined ||
          Date.now() - fetchedAt >= calendar.pollIntervalMs()
        ) {
          calendar.triggerRefresh();
        }
      });
    isSubscribing = false;
  }
}
