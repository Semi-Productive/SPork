import { CalendarIntegrationEvent } from '../calendar-integration/calendar-integration.model';
import { isAllDayCalendarEvent } from '../schedule/schedule.model';
import { isEventOnLogicalDay } from '../work-view/today-agenda/build-today-agenda';
import { WidgetEvent } from './widget-data.model';

const MAX_WIDGET_EVENTS_PER_DAY = 50;

const compareStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// start, then end, title by code units, id: the order native sorts by too
const compareWidgetEvents = (a: WidgetEvent, b: WidgetEvent): number =>
  a.startsAt - b.startsAt ||
  a.durationMs - b.durationMs ||
  compareStr(a.title, b.title) ||
  compareStr(a.id, b.id);

/**
 * One day's events while some calendars haven't answered yet: theirs from the app's
 * last run, those of the others as they are now.
 */
export const mergeLastRunEvents = (
  live: WidgetEvent[],
  lastRun: WidgetEvent[],
  awaitedProviderIds: readonly string[],
): WidgetEvent[] => {
  const isAwaited = (ev: WidgetEvent): boolean =>
    awaitedProviderIds.some((providerId) => ev.id.startsWith(`${providerId}:`));
  return [...lastRun.filter(isAwaited), ...live.filter((ev) => !isAwaited(ev))]
    .sort(compareWidgetEvents)
    .slice(0, MAX_WIDGET_EVENTS_PER_DAY);
};

/**
 * Android can't parse the app's `hsl()` provider colours, so the canvas rewrites any
 * CSS colour. It keeps its old value on an invalid one, hence the two starting
 * values; a colour with transparency comes back as `rgba()` and is dropped.
 */
const toHexColor = (
  ctx: CanvasRenderingContext2D | null,
  color: string | undefined,
): string | undefined => {
  if (!ctx || !color) {
    return undefined;
  }
  const [a, b] = ['#000000', '#ffffff'].map((start) => {
    ctx.fillStyle = start;
    ctx.fillStyle = color;
    return String(ctx.fillStyle);
  });
  return a === b && a.startsWith('#') ? a : undefined;
};

/**
 * Each day's events as the Android widget lists them, from already visible events.
 * Descriptions stay in the app.
 */
export const buildWidgetEvents = (
  visibleEvents: CalendarIntegrationEvent[],
  days: readonly { dayStr: string }[],
  offsetMs: number,
): WidgetEvent[][] => {
  const ctx = document.createElement('canvas').getContext('2d');

  return days.map(({ dayStr }) =>
    visibleEvents
      .filter((ev) => isEventOnLogicalDay(ev, dayStr, offsetMs))
      .map((ev): WidgetEvent => {
        const color = toHexColor(ctx, ev.color);
        return {
          id: `${ev.calProviderId}:${ev.id}`,
          title: ev.title,
          startsAt: ev.start,
          durationMs: ev.duration,
          ...(isAllDayCalendarEvent(ev) ? { isAllDay: true as const } : {}),
          ...(color ? { color } : {}),
          // the same allowlist as iCal's URL property (getSafeVEventUrl)
          ...(ev.url && /^https?:\/\//i.test(ev.url) ? { url: ev.url } : {}),
        };
      })
      .sort(compareWidgetEvents)
      .slice(0, MAX_WIDGET_EVENTS_PER_DAY),
  );
};
