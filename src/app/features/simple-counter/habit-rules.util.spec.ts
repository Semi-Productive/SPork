/* eslint-disable @typescript-eslint/naming-convention */
import {
  getHabitWeekCount,
  getHabitWidgetMode,
  isHabitDayEnabled,
  isHabitOnWidget,
  isSimpleCompletionHabit,
} from './habit-rules.util';
import { SimpleCounter, SimpleCounterType } from './simple-counter.model';

const counter = (partial: Partial<SimpleCounter> = {}): SimpleCounter =>
  ({
    id: 'c1',
    title: 'Habit',
    isEnabled: true,
    type: SimpleCounterType.ClickCounter,
    isTrackStreaks: true,
    countOnDay: {},
    ...partial,
  }) as SimpleCounter;

describe('habit-rules.util', () => {
  describe('isSimpleCompletionHabit', () => {
    it('is true for a streak click counter without a goal', () => {
      expect(isSimpleCompletionHabit(counter())).toBe(true);
    });

    it('is true for goal 0 and goal 1', () => {
      expect(isSimpleCompletionHabit(counter({ streakMinValue: 0 }))).toBe(true);
      expect(isSimpleCompletionHabit(counter({ streakMinValue: 1 }))).toBe(true);
    });

    it('is false for goals above 1', () => {
      expect(isSimpleCompletionHabit(counter({ streakMinValue: 3 }))).toBe(false);
    });

    it('is false when streaks are off (plain tally)', () => {
      expect(isSimpleCompletionHabit(counter({ isTrackStreaks: false }))).toBe(false);
      expect(isSimpleCompletionHabit(counter({ isTrackStreaks: undefined }))).toBe(false);
    });

    it('is false for avoid habits', () => {
      expect(isSimpleCompletionHabit(counter({ streakDirection: 'avoid' }))).toBe(false);
    });

    it('is false for stopwatch counters', () => {
      expect(
        isSimpleCompletionHabit(counter({ type: SimpleCounterType.StopWatch })),
      ).toBe(false);
    });
  });

  describe('isHabitDayEnabled', () => {
    it('is always enabled when streaks are off', () => {
      expect(
        isHabitDayEnabled(
          counter({ isTrackStreaks: false, streakWeekDays: { 1: true } }),
          3,
        ),
      ).toBe(true);
    });

    it('is always enabled in weekly-frequency mode', () => {
      expect(
        isHabitDayEnabled(
          counter({ streakMode: 'weekly-frequency', streakWeekDays: { 1: true } }),
          3,
        ),
      ).toBe(true);
    });

    it('is enabled everywhere when no weekdays are set', () => {
      expect(isHabitDayEnabled(counter(), 0)).toBe(true);
    });

    it('follows the specific weekdays', () => {
      const c = counter({
        streakMode: 'specific-days',
        streakWeekDays: { 1: true, 3: true },
      });
      expect(isHabitDayEnabled(c, 1)).toBe(true);
      expect(isHabitDayEnabled(c, 3)).toBe(true);
      expect(isHabitDayEnabled(c, 2)).toBe(false);
      expect(isHabitDayEnabled(c, 0)).toBe(false);
    });
  });

  describe('getHabitWeekCount', () => {
    // 2026-12-14 is a Monday, 2026-12-20 the Sunday ending that week
    const c = counter({
      countOnDay: {
        '2026-12-13': 1, // Sunday of the previous week
        '2026-12-14': 1,
        '2026-12-16': 2,
        '2026-12-17': 0,
        '2026-12-20': 1,
        '2026-12-21': 1, // Monday of the next week
      },
    });

    it('counts days with a value from Monday to Sunday', () => {
      expect(getHabitWeekCount(c, '2026-12-16')).toBe(3);
    });

    it('treats a Monday as the first day of its week', () => {
      expect(getHabitWeekCount(c, '2026-12-14')).toBe(3);
      expect(getHabitWeekCount(c, '2026-12-21')).toBe(1);
    });

    it('treats a Sunday as the last day of its week', () => {
      expect(getHabitWeekCount(c, '2026-12-20')).toBe(3);
      expect(getHabitWeekCount(c, '2026-12-13')).toBe(1);
    });

    it('is 0 without any ticks', () => {
      expect(getHabitWeekCount(counter({ countOnDay: undefined }), '2026-12-16')).toBe(0);
    });

    it('counts the whole week across a DST change', () => {
      // EU DST ended 2026-10-25 (a Sunday); week is Mon 10-19 .. Sun 10-25
      const dst = counter({
        countOnDay: {
          '2026-10-19': 1,
          '2026-10-24': 1,
          '2026-10-25': 1,
          '2026-10-26': 1,
        },
      });
      expect(getHabitWeekCount(dst, '2026-10-22')).toBe(3);
      expect(getHabitWeekCount(dst, '2026-10-25')).toBe(3);
      // US DST began 2026-03-08 (a Sunday); week is Mon 03-02 .. Sun 03-08
      const us = counter({
        countOnDay: { '2026-03-02': 1, '2026-03-08': 1, '2026-03-09': 1 },
      });
      expect(getHabitWeekCount(us, '2026-03-08')).toBe(2);
    });
  });
  describe('getHabitWidgetMode', () => {
    const weekly = { streakMode: 'weekly-frequency' as const, streakWeeklyFrequency: 3 };

    it('defaults to hide-when-done when missing', () => {
      expect(getHabitWidgetMode(counter())).toBe('hide-when-done');
    });

    it('reads hide-when-done and hidden as stored', () => {
      expect(getHabitWidgetMode(counter({ widgetMode: 'hide-when-done' }))).toBe(
        'hide-when-done',
      );
      expect(getHabitWidgetMode(counter({ widgetMode: 'hidden' }))).toBe('hidden');
    });

    it('reads unknown values as hide-when-done', () => {
      expect(getHabitWidgetMode(counter({ widgetMode: 'from-the-future' }))).toBe(
        'hide-when-done',
      );
    });

    it('reads garbage such as a number as hide-when-done', () => {
      expect(getHabitWidgetMode(counter({ widgetMode: 5 as unknown as string }))).toBe(
        'hide-when-done',
      );
    });

    it('keeps hide-when-week-met on a weekly habit with a goal', () => {
      expect(
        getHabitWidgetMode(counter({ ...weekly, widgetMode: 'hide-when-week-met' })),
      ).toBe('hide-when-week-met');
    });

    it('reads hide-when-week-met on a weekday habit as hide-when-done', () => {
      expect(
        getHabitWidgetMode(
          counter({ streakMode: 'specific-days', widgetMode: 'hide-when-week-met' }),
        ),
      ).toBe('hide-when-done');
      expect(getHabitWidgetMode(counter({ widgetMode: 'hide-when-week-met' }))).toBe(
        'hide-when-done',
      );
    });

    it('reads hide-when-week-met on a weekly habit without a goal as hide-when-done', () => {
      expect(
        getHabitWidgetMode(
          counter({
            streakMode: 'weekly-frequency',
            streakWeeklyFrequency: 0,
            widgetMode: 'hide-when-week-met',
          }),
        ),
      ).toBe('hide-when-done');
      expect(
        getHabitWidgetMode(
          counter({ streakMode: 'weekly-frequency', widgetMode: 'hide-when-week-met' }),
        ),
      ).toBe('hide-when-done');
    });
  });

  describe('isHabitOnWidget', () => {
    it('is true for an enabled simple completion habit', () => {
      expect(isHabitOnWidget(counter())).toBe(true);
    });

    it('is false when disabled, not a simple completion, or hidden', () => {
      expect(isHabitOnWidget(counter({ isEnabled: false }))).toBe(false);
      expect(isHabitOnWidget(counter({ streakMinValue: 3 }))).toBe(false);
      expect(isHabitOnWidget(counter({ widgetMode: 'hidden' }))).toBe(false);
    });
  });
});
