import { SimpleCounter, SimpleCounterType } from './simple-counter.model';
import {
  getWeekCompletionCount,
  getWeekStart,
  isAvoidHabit,
} from './get-simple-counter-streak-duration';

/** Whether a habit is scheduled on the given weekday (0 = Sunday). */
export const isHabitDayEnabled = (counter: SimpleCounter, dow: number): boolean => {
  if (!counter.isTrackStreaks || counter.streakMode === 'weekly-frequency') {
    return true;
  }
  // Default to 'specific-days' logic
  if (!counter.streakWeekDays) {
    return true;
  }
  return !!counter.streakWeekDays[dow];
};

/**
 * Simple completion: a habit tracked as a streak whose goal is a single click.
 * Streak tracking is required because the settings dialog clears streakMinValue
 * whenever streaks are off, which would otherwise render plain tallies (the
 * shipped "Coffee Counter" default) as a checkmark and hide their count.
 */
export const isSimpleCompletionHabit = (counter: SimpleCounter): boolean =>
  counter.type === SimpleCounterType.ClickCounter &&
  !!counter.isTrackStreaks &&
  // in avoid mode a click is a slip, not a completion
  !isAvoidHabit(counter) &&
  (!counter.streakMinValue || counter.streakMinValue === 1);

/**
 * Days with a value of at least 1 in the Monday-started week containing dayStr
 * ('YYYY-MM-DD'). Parsed at local noon so no DST shift moves it to a neighbouring day.
 */
export const getHabitWeekCount = (counter: SimpleCounter, dayStr: string): number => {
  const [y, m, d] = dayStr.split('-').map(Number);
  const countOnDay = counter.countOnDay || {};
  return getWeekCompletionCount(
    getWeekStart(new Date(y, m - 1, d, 12)),
    (day) => (countOnDay[day] ?? 0) > 0,
  );
};

export type HabitWidgetMode = 'hide-when-done' | 'hide-when-week-met' | 'hidden';

/**
 * Resolves the stored, open-ended `widgetMode` string. Missing, unknown or garbage
 * values mean 'hide-when-done'; 'hide-when-week-met' only counts on a weekly-frequency
 * habit with a goal of at least 1.
 */
export const getHabitWidgetMode = (counter: SimpleCounter): HabitWidgetMode => {
  if (counter.widgetMode === 'hidden') {
    return 'hidden';
  }
  if (
    counter.widgetMode === 'hide-when-week-met' &&
    counter.streakMode === 'weekly-frequency' &&
    (counter.streakWeeklyFrequency ?? 0) >= 1
  ) {
    return 'hide-when-week-met';
  }
  return 'hide-when-done';
};

/** Whether a habit can appear on a widget at all. */
export const isHabitOnWidget = (counter: SimpleCounter): boolean =>
  counter.isEnabled &&
  isSimpleCompletionHabit(counter) &&
  getHabitWidgetMode(counter) !== 'hidden';
