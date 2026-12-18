import { createSelector } from '@ngrx/store';
import { selectAllSimpleCounters } from '../../simple-counter/store/simple-counter.reducer';
import { SimpleCounter } from '../../simple-counter/simple-counter.model';
import {
  getHabitWeekCount,
  getHabitWidgetMode,
  isHabitDayEnabled,
  isHabitOnWidget,
} from '../../simple-counter/habit-rules.util';
import {
  selectStartOfNextDayDiffMs,
  selectTodayStr,
} from '../../../root-store/app-state/app-state.selectors';
import {
  selectTaskEntities,
  selectTaskSchedulingSnapshot,
} from '../../tasks/store/task.selectors';
import {
  getLogicalTodayStartMs,
  isTaskOverdueByThreshold,
} from '../../tasks/util/is-task-overdue';
import { selectAppFeaturesConfig } from '../../config/store/global-config.reducer';
import { selectProjectFeatureState } from '../../project/store/project.selectors';
import { IS_ANDROID_WEB_VIEW } from '../../../util/is-android-web-view';
import {
  getDueSortKey,
  MAX_WIDGET_PROJECT_TASKS,
  selectWidgetData,
} from './widget.selectors';
import { WidgetData, WidgetHabit, WidgetTask } from '../widget-data.model';
import { Task } from '../../tasks/task.model';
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

export interface WidgetOverdueIds {
  ids: string[];
  hasMore?: true;
}

const isSameOverdueIds = (
  a: Record<string, WidgetOverdueIds>,
  b: Record<string, WidgetOverdueIds>,
): boolean => {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        !!b[key] &&
        a[key].hasMore === b[key].hasMore &&
        a[key].ids.length === b[key].ids.length &&
        a[key].ids.every((id, i) => id === b[key].ids[i]),
    )
  );
};

/**
 * The ids each next day lists as overdue: open tasks whose due date is before that
 * day, oldest first, cut at the widget's list size. A task due today is overdue
 * tomorrow, which the pushed overdue list of today cannot know. Keeps its previous
 * result while the lists are the same, so a recompute for an unrelated task change
 * does not rebuild the snapshot.
 */
export const selectWidgetOverdueIdsByNextDay = createSelector(
  selectTaskSchedulingSnapshot,
  selectTodayStr,
  selectStartOfNextDayDiffMs,
  (() => {
    let prev: Record<string, WidgetOverdueIds> = {};
    return (
      snapshot: ReturnType<typeof selectTaskSchedulingSnapshot>,
      todayStr: string,
      startOfNextDayDiffMs: number,
    ): Record<string, WidgetOverdueIds> => {
      const next: Record<string, WidgetOverdueIds> = {};
      for (const dayStr of getWidgetNextDayStrs(todayStr)) {
        const thresholdMs = getLogicalTodayStartMs(dayStr, startOfNextDayDiffMs);
        const overdue = snapshot
          .filter(
            (snap) => !snap.isDone && isTaskOverdueByThreshold(snap, dayStr, thresholdMs),
          )
          .sort((a, b) => getDueSortKey(a) - getDueSortKey(b));
        next[dayStr] = {
          ids: overdue.slice(0, MAX_WIDGET_PROJECT_TASKS).map((snap) => snap.id),
          ...(overdue.length > MAX_WIDGET_PROJECT_TASKS && { hasMore: true as const }),
        };
      }
      if (isSameOverdueIds(prev, next)) {
        return prev;
      }
      prev = next;
      return next;
    };
  })(),
);

/**
 * What the Android app pushes: the base blob plus the habits and the overdue list of
 * each next day, and the habits of today. With habits off for the widget no `habits`
 * field is written; the per-day overdue lists are written regardless.
 *
 * A next day's overdue task can belong to a project whose colour the base blob lacks
 * (no base list names it, e.g. a project hidden from the menu whose task sits past a
 * next day's cut), so its colour is added to `projectColors` here, as
 * `selectWidgetData` does for the rows it writes.
 */
export const selectWidgetSnapshot = createSelector(
  selectWidgetData,
  selectWidgetHabitsByDay,
  selectWidgetOverdueIdsByNextDay,
  selectTaskEntities,
  selectProjectFeatureState,
  (base, habitsByDay, overdueByDay, taskEntities, projectState): WidgetData => {
    const projectColors = { ...base.projectColors };
    const toWidgetTask = (task: Task): WidgetTask => {
      const projectId = task.projectId;
      if (projectId && !projectColors[projectId]) {
        const color = projectState.entities[projectId]?.theme?.primary;
        if (color) {
          projectColors[projectId] = color;
        }
      }
      return {
        id: task.id,
        title: task.title,
        isDone: task.isDone,
        ...(projectId && { projectId }),
      };
    };
    const nextDays = base.nextDays.map((day) => {
      const overdue = overdueByDay[day.dayStr];
      return {
        ...day,
        ...(habitsByDay?.[day.dayStr] && { habits: habitsByDay[day.dayStr] }),
        ...(overdue && {
          overdue: overdue.ids.flatMap((id) => {
            const task = taskEntities[id];
            return task ? [toWidgetTask(task)] : [];
          }),
          ...(overdue.hasMore && { overdueHasMore: true as const }),
        }),
      };
    });
    return {
      ...base,
      ...(habitsByDay && { habits: habitsByDay[base.dayStr] ?? [] }),
      projectColors,
      nextDays,
    };
  },
);

/** Android pushes the snapshot with habits; iOS keeps the plain widget data. */
export const getWidgetPushSelector = (
  isAndroid: boolean,
): typeof selectWidgetSnapshot | typeof selectWidgetData =>
  isAndroid ? selectWidgetSnapshot : selectWidgetData;

export const selectWidgetPushData = getWidgetPushSelector(IS_ANDROID_WEB_VIEW);
