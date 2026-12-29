import { CalendarIntegrationEvent } from '../calendar-integration/calendar-integration.model';
import { buildWidgetEvents } from './build-widget-events';

const H = 60 * 60 * 1000;
const at = (day: number, hour = 0, min = 0): number =>
  new Date(2026, 5, day, hour, min).getTime();
const ev = (
  p: Partial<CalendarIntegrationEvent> & { id: string; start: number },
): CalendarIntegrationEvent => ({
  calProviderId: 'p',
  title: p.id,
  duration: H,
  issueProviderKey: 'ICAL',
  ...p,
});
const DAYS = [{ dayStr: '2026-06-10' }, { dayStr: '2026-06-11' }];
const build = (
  events: CalendarIntegrationEvent[],
  offsetMs = 0,
): ReturnType<typeof buildWidgetEvents> => buildWidgetEvents(events, DAYS, offsetMs);

describe('buildWidgetEvents()', () => {
  it('should return one list per day, sorted by start', () => {
    const [first, second] = build([
      ev({ id: 'late', start: at(10, 15) }),
      ev({ id: 'next', start: at(11, 9) }),
      ev({ id: 'early', start: at(10, 9) }),
    ]);

    expect(first.map((e) => e.title)).toEqual(['early', 'late']);
    expect(second.map((e) => e.title)).toEqual(['next']);
  });

  it('should order equal starts by end, then title, then id', () => {
    const [first] = build([
      ev({ id: '3', title: 'b', start: at(10, 9) }),
      ev({ id: '2', title: 'a', start: at(10, 9) }),
      ev({ id: '1', title: 'a', start: at(10, 9) }),
      ev({ id: '4', title: 'z', start: at(10, 9), duration: H / 2 }),
    ]);

    expect(first.map((e) => e.id)).toEqual(['p:4', 'p:1', 'p:2', 'p:3']);
  });

  it('should compare titles by code units, not by locale', () => {
    const [first] = build([
      ev({ id: '1', title: 'a', start: at(10, 9) }),
      ev({ id: '2', title: 'B', start: at(10, 9) }),
    ]);

    expect(first.map((e) => e.title)).toEqual(['B', 'a']);
  });

  it('should send the model fields only, without description', () => {
    const [first] = build([
      ev({
        id: 'e1',
        title: 'Lunch',
        start: at(10, 12),
        description: 'secret',
      }),
    ]);

    expect(first).toEqual([
      { id: 'p:e1', title: 'Lunch', startsAt: at(10, 12), durationMs: H },
    ]);
  });

  it('should keep a url only when it is http or https', () => {
    const urls = [
      'https://example.com/a',
      'HTTP://example.com/b',
      'javascript:alert(1)',
      'file:///etc/hosts',
      'intent://example.com/#Intent;end',
      'example.com/c',
      '',
    ];
    const [first] = build(
      urls.map((url, i) => ev({ id: `${i}`, start: at(10, 9 + i), url })),
    );

    expect(first.map((e) => e.url)).toEqual([
      'https://example.com/a',
      'HTTP://example.com/b',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect('url' in first[2]).toBe(false);
  });

  it('should mark all-day events and timed events of 24h or more as all-day', () => {
    const [first] = build([
      ev({ id: 'date', start: at(10), duration: 24 * H, isAllDay: true }),
      ev({ id: 'long', start: at(10, 1), duration: 25 * H }),
      ev({ id: 'timed', start: at(10, 9) }),
    ]);

    expect(first.map((e) => e.isAllDay)).toEqual([true, true, undefined]);
  });

  it('should pass the start-of-next-day offset on', () => {
    const [first, second] = build([ev({ id: 'night', start: at(11, 1) })], 4 * H);

    expect(first.length).toBe(1);
    expect(second.length).toBe(0);
  });

  it('should keep at most 50 events a day, the earliest ones', () => {
    const events = Array.from({ length: 60 }, (_, i) =>
      ev({ id: `${i}`, start: at(10, 1, 59 - i) }),
    );

    const [first] = build(events);

    expect(first.length).toBe(50);
    expect(first[0].id).toBe('p:59');
    expect(first[49].id).toBe('p:10');
  });

  it('should send colours as #rrggbb', () => {
    const [first] = build([
      ev({ id: 'hsl', start: at(10, 1), color: 'hsl(0, 60%, 55%)' }),
      ev({ id: 'short', start: at(10, 2), color: '#ABC' }),
      ev({ id: 'named', start: at(10, 3), color: 'red' }),
    ]);

    expect(first.map((e) => e.color)).toEqual(['#d14747', '#aabbcc', '#ff0000']);
  });

  it('should omit a colour that cannot be converted', () => {
    const [first] = build([
      ev({ id: 'none', start: at(10, 1) }),
      ev({ id: 'bad', start: at(10, 2), color: 'not-a-colour' }),
      ev({ id: 'alpha', start: at(10, 3), color: 'rgba(0, 0, 0, 0.5)' }),
    ]);

    expect(first.length).toBe(3);
    expect(first.some((e) => 'color' in e)).toBeFalse();
  });
});
