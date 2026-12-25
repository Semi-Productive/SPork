import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  Injector,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Log } from '../../core/log';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../util/is-android-web-view';
import { CalendarIntegrationEvent } from '../calendar-integration/calendar-integration.model';
import { CalendarIntegrationService } from '../calendar-integration/calendar-integration.service';
import { getVisibleCalendarEvents } from '../calendar-integration/get-visible-calendar-events';
import { HiddenCalendarProvidersService } from '../calendar-integration/hidden-calendar-providers.service';

// each poll returns new objects, so only the content tells whether anything changed
const isSameContent = (
  a: CalendarIntegrationEvent[],
  b: CalendarIntegrationEvent[],
): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The calendar events the Android widget lists: those of every calendar the app
 * shows, held from `start()` for the app's life. Holds nothing on other platforms.
 */
@Injectable({ providedIn: 'root' })
export class WidgetCalendarEventsService {
  private _isAndroid = inject(IS_ANDROID_WEB_VIEW_TOKEN);
  private _injector = inject(Injector);
  private _destroyRef = inject(DestroyRef);
  private _hiddenCalendarProviders = inject(HiddenCalendarProvidersService);
  private _events = signal<CalendarIntegrationEvent[]>([], { equal: isSameContent });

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
    this._injector
      .get(CalendarIntegrationService)
      .calendarEvents$.pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe({
        next: (entries) => this._events.set(entries.flatMap((entry) => entry.items)),
        error: () => Log.err('Widget calendar events stream failed'),
      });
  }
}
