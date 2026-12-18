import { createSelector } from '@ngrx/store';
import { selectAllSimpleCounters } from '../../simple-counter/store/simple-counter.reducer';
import { SimpleCounter } from '../../simple-counter/simple-counter.model';
import {
  getHabitWeekCount,
  getHabitWidgetMode,
  isHabitDayEnabled,
  isHabitOnWidget,
} from '../../simple-counter/habit-rules.util';
import { selectTodayStr } from '../../../root-store/app-state/app-state.selectors';
import { selectAppFeaturesConfig } from '../../config/store/global-config.reducer';
import { IS_ANDROID_WEB_VIEW } from '../../../util/is-android-web-view';
import { selectWidgetData } from './widget.selectors';
import { WidgetData, WidgetHabit } from '../widget-data.model';
import { getWidgetNextDayStrs } from './widget-next-days.selectors';

const isSameList = (a: readonly SimpleCounter[], b: readonly SimpleCounter[]): boolean =>
  a.length === b.length && a.every((counter, i) => counter === b[i]);

/**
 * The habits that can appear on a widget at all, in store order. Keeps its previous
 * array while the habits are the same entities: a running stopwatch counter changes
 * its entity every second, and nothing downstream should recompute for that.
 */
export const selectWidgetHabitSources = createSelector(
  selectAllSimpleCounters,
  (() => {
    let prev: SimpleCounter[] = [];
    return (counters: SimpleCounter[]): SimpleCounter[] => {
      const next = counters.filter(isHabitOnWidget);
      if (isSameList(prev, next)) {
        return prev;
      }
      prev = next;
      return next;
    };
  })(),
);

/**
 * The habits each of today and the seven next days lists, or null when habits are
 * off for the widget. A missing widget switch counts as on: a whole-config conflict
 * can install an older client's config without the key.
 */
export const selectWidgetHabitsByDay = createSelector(
  selectWidgetHabitSources,
  selectTodayStr,
  selectAppFeaturesConfig,
  (sources, todayStr, features): Record<string, WidgetHabit[]> | null => {
    if (!features.isHabitsEnabled || features.isHabitsOnWidgetEnabled === false) {
      return null;
    }
    const result: Record<string, WidgetHabit[]> = {};
    for (const dayStr of [todayStr, ...getWidgetNextDayStrs(todayStr)]) {
      const [y, m, d] = dayStr.split('-').map(Number);
      const dow = new Date(y, m - 1, d, 12).getDay();
      const habits: WidgetHabit[] = [];
      for (const counter of sources) {
        if (!isHabitDayEnabled(counter, dow)) {
          continue;
        }
        const isDone = (counter.countOnDay?.[dayStr] ?? 0) > 0;
        if (
          !isDone &&
          getHabitWidgetMode(counter) === 'hide-when-week-met' &&
          getHabitWeekCount(counter, dayStr) >= (counter.streakWeeklyFrequency ?? 0)
        ) {
          continue;
        }
        habits.push({ id: counter.id, title: counter.title, isDone });
      }
      result[dayStr] = habits;
    }
    return result;
  },
);

/**
 * What the Android app pushes: the base blob plus the habits of today and of each next
 * day. With habits off for the widget the base blob is returned as is, so no `habits`
 * field is written.
 */
export const selectWidgetSnapshot = createSelector(
  selectWidgetData,
  selectWidgetHabitsByDay,
  (base, habitsByDay): WidgetData => {
    if (!habitsByDay) {
      return base;
    }
    return {
      ...base,
      habits: habitsByDay[base.dayStr] ?? [],
      nextDays: base.nextDays.map((day) =>
        habitsByDay[day.dayStr] ? { ...day, habits: habitsByDay[day.dayStr] } : day,
      ),
    };
  },
);

/** Android pushes the snapshot with habits; iOS keeps the plain widget data. */
export const getWidgetPushSelector = (
  isAndroid: boolean,
): typeof selectWidgetSnapshot | typeof selectWidgetData =>
  isAndroid ? selectWidgetSnapshot : selectWidgetData;

export const selectWidgetPushData = getWidgetPushSelector(IS_ANDROID_WEB_VIEW);
