/* eslint-disable @typescript-eslint/naming-convention */
import {
  getWidgetPushSelector,
  selectWidgetHabitSources,
  selectWidgetHabitsByDay,
  selectWidgetSnapshot,
} from './widget-today-extras.selectors';
import { selectWidgetData } from './widget.selectors';
import { EMPTY_SIMPLE_COUNTER } from '../../simple-counter/simple-counter.const';
import {
  SimpleCounter,
  SimpleCounterType,
} from '../../simple-counter/simple-counter.model';
import { WidgetData } from '../widget-data.model';
import { AppFeaturesConfig } from '../../config/global-config.model';

// Friday; the next days run Saturday 2026-07-18 to Friday 2026-07-24.
const FRIDAY = '2026-07-17';
const SATURDAY = '2026-07-18';
const MONDAY = '2026-07-20';

const habit = (id: string, partial: Partial<SimpleCounter> = {}): SimpleCounter => ({
  ...EMPTY_SIMPLE_COUNTER,
  id,
  title: `Habit ${id}`,
  isEnabled: true,
  type: SimpleCounterType.ClickCounter,
  isTrackStreaks: true,
  ...partial,
});

const FEATURES = {
  isHabitsEnabled: true,
  isHabitsOnWidgetEnabled: true,
} as AppFeaturesConfig;

describe('widget-today-extras selectors', () => {
  describe('selectWidgetHabitSources', () => {
    it('should keep only habits that can appear on a widget, in store order', () => {
      const a = habit('a');
      const b = habit('b', { widgetMode: 'hidden' });
      const c = habit('c', { isEnabled: false });
      const d = habit('d', { isTrackStreaks: false });
      const e = habit('e');
      expect(selectWidgetHabitSources.projector([a, b, c, d, e])).toEqual([a, e]);
    });

    it('should return the same array while only an unrelated counter changes', () => {
      const a = habit('a');
      const stopwatch = (countOnDay: Record<string, number>): SimpleCounter =>
        habit('sw', { type: SimpleCounterType.StopWatch, countOnDay });
      const first = selectWidgetHabitSources.projector([a, stopwatch({ [FRIDAY]: 1 })]);
      const second = selectWidgetHabitSources.projector([a, stopwatch({ [FRIDAY]: 2 })]);
      expect(second).toBe(first);
    });

    it('should return a new array when a habit changes', () => {
      const a = habit('a');
      const first = selectWidgetHabitSources.projector([a]);
      const second = selectWidgetHabitSources.projector([
        { ...a, countOnDay: { [FRIDAY]: 1 } },
      ]);
      expect(second).not.toBe(first);
      expect(second[0].countOnDay[FRIDAY]).toBe(1);
    });
  });

  describe('selectWidgetHabitsByDay', () => {
    const byDay = (
      sources: SimpleCounter[],
      features: Partial<AppFeaturesConfig> = {},
      todayStr = FRIDAY,
    ): ReturnType<typeof selectWidgetHabitsByDay.projector> =>
      selectWidgetHabitsByDay.projector(sources, todayStr, {
        ...FEATURES,
        ...features,
      });

    it('should cover today and the seven days after it', () => {
      const result = byDay([habit('a')])!;
      expect(Object.keys(result)).toEqual([
        FRIDAY,
        '2026-07-18',
        '2026-07-19',
        '2026-07-20',
        '2026-07-21',
        '2026-07-22',
        '2026-07-23',
        '2026-07-24',
      ]);
    });

    it('should list a weekday habit only on its days', () => {
      // Saturday (6) and Monday (1)
      const a = habit('a', { streakWeekDays: { 6: true, 1: true } as never });
      const result = byDay([a])!;
      expect(result[FRIDAY]).toEqual([]);
      expect(result[SATURDAY].map((h) => h.id)).toEqual(['a']);
      expect(result['2026-07-19']).toEqual([]);
      expect(result[MONDAY].map((h) => h.id)).toEqual(['a']);
    });

    it('should list a weekly-frequency habit on every day', () => {
      const a = habit('a', { streakMode: 'weekly-frequency', streakWeeklyFrequency: 3 });
      const result = byDay([a])!;
      expect(Object.values(result).every((list) => list.length === 1)).toBeTrue();
    });

    it('should carry id, title and isDone per day', () => {
      const a = habit('a', {
        streakMode: 'weekly-frequency',
        countOnDay: { [FRIDAY]: 1, [SATURDAY]: 0 },
      });
      const result = byDay([a])!;
      expect(result[FRIDAY]).toEqual([{ id: 'a', title: 'Habit a', isDone: true }]);
      expect(result[SATURDAY]).toEqual([{ id: 'a', title: 'Habit a', isDone: false }]);
      expect(result[MONDAY][0].isDone).toBeFalse();
    });

    describe('hide-when-week-met', () => {
      const weekly = (countOnDay: Record<string, number>): SimpleCounter =>
        habit('a', {
          streakMode: 'weekly-frequency',
          streakWeeklyFrequency: 2,
          widgetMode: 'hide-when-week-met',
          countOnDay,
        });

      it('should hide the habit for the rest of the week once the goal is met', () => {
        // Monday and Tuesday done: the week of Friday 2026-07-17 has met 2 of 2
        const result = byDay([weekly({ '2026-07-13': 1, '2026-07-14': 1 })])!;
        expect(result[FRIDAY]).toEqual([]);
        expect(result[SATURDAY]).toEqual([]);
        expect(result['2026-07-19']).toEqual([]);
        // the next Monday starts a new week
        expect(result[MONDAY].map((h) => h.id)).toEqual(['a']);
      });

      it('should keep the habit while the goal is not met', () => {
        const result = byDay([weekly({ '2026-07-13': 1 })])!;
        expect(result[FRIDAY].map((h) => h.id)).toEqual(['a']);
      });

      it('should keep a habit done on that day so the tick shows', () => {
        const result = byDay([weekly({ '2026-07-13': 1, [FRIDAY]: 1 })])!;
        expect(result[FRIDAY]).toEqual([{ id: 'a', title: 'Habit a', isDone: true }]);
        expect(result[SATURDAY]).toEqual([]);
      });
    });

    it('should give null when either switch is off', () => {
      const a = habit('a');
      expect(byDay([a], { isHabitsEnabled: false })).toBeNull();
      expect(byDay([a], { isHabitsOnWidgetEnabled: false })).toBeNull();
    });

    it('should count a missing widget switch as on', () => {
      const result = byDay([habit('a')], { isHabitsOnWidgetEnabled: undefined })!;
      expect(result[FRIDAY].length).toBe(1);
    });

    it('should resolve weekdays from local noon of the date', () => {
      // a Sunday-only habit must show on 2026-07-19 whatever the time zone
      const a = habit('a', { streakWeekDays: { 0: true } as never });
      const result = byDay([a])!;
      expect(Object.keys(result).filter((d) => result[d].length)).toEqual(['2026-07-19']);
    });
  });

  describe('selectWidgetSnapshot', () => {
    const base = {
      v: 1,
      dayStr: FRIDAY,
      tasks: [],
      nextDays: [
        { dayStr: SATURDAY, validUntil: 1, tasks: [] },
        { dayStr: MONDAY, validUntil: 2, tasks: [] },
      ],
    } as unknown as WidgetData;
    const byDay = {
      [FRIDAY]: [{ id: 'a', title: 'A', isDone: true }],
      [SATURDAY]: [{ id: 'b', title: 'B', isDone: false }],
      [MONDAY]: [],
    };

    it('should add habits to the root and match next days by dayStr', () => {
      const result = selectWidgetSnapshot.projector(base, byDay);
      expect(result.habits).toEqual(byDay[FRIDAY]);
      expect(result.nextDays[0].habits).toEqual(byDay[SATURDAY]);
      expect(result.nextDays[1].habits).toEqual([]);
    });

    it('should leave a next day without habits when its day is not in the map', () => {
      const result = selectWidgetSnapshot.projector(base, { [FRIDAY]: [] });
      expect('habits' in result.nextDays[0]).toBe(false);
    });

    it('should write no habits field at all when habits are off', () => {
      const result = selectWidgetSnapshot.projector(base, null);
      expect(result).toBe(base);
      expect('habits' in result).toBe(false);
    });

    it('should not mutate the base snapshot', () => {
      selectWidgetSnapshot.projector(base, byDay);
      expect('habits' in base).toBe(false);
      expect('habits' in base.nextDays[0]).toBe(false);
    });
  });
});

describe('getWidgetPushSelector', () => {
  it('uses the habit snapshot on Android and the plain data elsewhere', () => {
    expect(getWidgetPushSelector(true)).toBe(selectWidgetSnapshot);
    expect(getWidgetPushSelector(false)).toBe(selectWidgetData);
  });
});
