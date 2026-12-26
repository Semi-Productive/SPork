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
import {
  selectAppFeaturesConfig,
  selectLocalizationConfig,
  selectReminderConfig,
  selectTasksConfig,
} from '../../config/store/global-config.reducer';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { INBOX_PROJECT } from '../../project/project.const';
import { selectProjectFeatureState } from '../../project/store/project.selectors';
import { IS_ANDROID_WEB_VIEW } from '../../../util/is-android-web-view';
import {
  getDueSortKey,
  getTimedRowFields,
  MAX_WIDGET_PROJECT_TASKS,
  selectWidgetData,
} from './widget.selectors';
import {
  WidgetData,
  WidgetHabit,
  WidgetQuickAddConfig,
  WidgetTask,
} from '../widget-data.model';
import { Task } from '../../tasks/task.model';
import {
  LocalizationConfig,
  ReminderConfig,
  TasksConfig,
} from '../../config/global-config.model';
import { ProjectState } from '../../project/project.model';
import { Dictionary } from '@ngrx/entity';
import {
  getWidgetNextDayStrs,
  selectWidgetNextDayPlans,
  WidgetNextDayPlan,
} from './widget-next-days.selectors';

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
 * result while the lists are the same. `selectWidgetSnapshot` leaves out the
 * instances the app would delete on that day.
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
 * For each next day, the ids of the "skip overdue" repeat configs due on that day or
 * an earlier next day: by then the app has made a newer instance of each.
 */
const getSkipOverdueCfgIdsByDay = (
  plans: readonly WidgetNextDayPlan[],
): Map<string, ReadonlySet<string>> => {
  const byDay = new Map<string, ReadonlySet<string>>();
  const soFar = new Set<string>();
  for (const plan of plans) {
    for (const cfg of plan.repeatCfgs) {
      if (cfg.skipOverdue) {
        soFar.add(cfg.id);
      }
    }
    byDay.set(plan.dayStr, new Set(soFar));
  }
  return byDay;
};

/**
 * Whether the app's first run on a day deletes this overdue task:
 * TaskRepeatCleanupEffects removes an older instance of a "skip overdue" repeat once
 * a newer one exists, unless it has time spent or subtask progress.
 *
 * shortcut: the cleanup also keeps an instance the user edited (title, notes,
 * estimate, ...). That check is not mirrored, so an edited instance is left out here
 * until the app runs.
 */
const isDeletedOnFirstRun = (
  task: Task,
  skipOverdueCfgIds: ReadonlySet<string>,
  taskEntities: Dictionary<Task>,
): boolean =>
  !!task.repeatCfgId &&
  !task.parentId &&
  skipOverdueCfgIds.has(task.repeatCfgId) &&
  !task.isDone &&
  !(task.timeSpent > 0) &&
  !task.subTaskIds.some((id) => {
    const subTask = taskEntities[id];
    return !!subTask && (subTask.isDone || subTask.timeSpent > 0);
  });

const DEFAULT_FIRST_DAY_OF_WEEK = 1;

/**
 * The settings the widget's quick add sheet needs. Falls back as the app does: Monday
 * for an unset or invalid first day (`CustomDateAdapter.getFirstDayOfWeek`), the
 * app default reminder, and the Inbox for a default project that is unset, missing
 * or archived (as the capture import resolves it).
 */
const getQuickAddConfig = (
  localization: LocalizationConfig,
  reminder: ReminderConfig,
  tasksCfg: TasksConfig,
  projectState: ProjectState,
): WidgetQuickAddConfig => {
  const firstDay = localization.firstDayOfWeek;
  const defaultId = tasksCfg.defaultProjectId;
  const defaultProject = defaultId ? projectState.entities[defaultId] : undefined;
  const project =
    defaultProject && !defaultProject.isArchived
      ? defaultProject
      : (projectState.entities[INBOX_PROJECT.id] ?? INBOX_PROJECT);
  return {
    firstDayOfWeek:
      typeof firstDay === 'number' && firstDay >= 0
        ? firstDay
        : DEFAULT_FIRST_DAY_OF_WEEK,
    defaultRemindOption:
      reminder.defaultTaskRemindOption ??
      DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!,
    defaultProject: { id: project.id, title: project.title },
  };
};

const NO_CFG_IDS: ReadonlySet<string> = new Set();

/**
 * What the Android app pushes: the base blob plus the habits and the overdue list of
 * each next day, the habits of today, and each day's timed subtasks. With habits off
 * for the widget no `habits` field is written; the per-day overdue lists are written
 * regardless. A day's overdue list leaves out the instances the app's first run that day would delete
 * (`isDeletedOnFirstRun`), so a daily "skip overdue" task is not listed twice:
 * overdue, and as that day's pending row.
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
  selectWidgetNextDayPlans,
  selectLocalizationConfig,
  selectReminderConfig,
  selectTasksConfig,
  selectStartOfNextDayDiffMs,
  (
    base,
    habitsByDay,
    overdueByDay,
    taskEntities,
    projectState,
    nextDayPlans,
    localization,
    reminder,
    tasksCfg,
    startOfNextDayDiffMs,
  ): WidgetData => {
    const projectColors = { ...base.projectColors };
    const skipOverdueCfgIdsByDay = getSkipOverdueCfgIdsByDay(nextDayPlans);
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
    // Subtasks of a listed task have no row of their own in `tasks`. A next day's ids
    // come from its plan, so a parent cut off `tasks` keeps its timed subtasks.
    const getTimedSubTasks = (
      listedIds: readonly string[],
      dayStr: string,
    ): WidgetTask[] =>
      listedIds.flatMap((parentId) =>
        (taskEntities[parentId]?.subTaskIds ?? []).flatMap((id) => {
          const task = taskEntities[id];
          const timed =
            task && getTimedRowFields(task, dayStr, startOfNextDayDiffMs, taskEntities);
          return timed ? [{ ...toWidgetTask(task), ...timed }] : [];
        }),
      );
    const planIdsByDay = new Map(nextDayPlans.map((p) => [p.dayStr, p.taskIds]));
    const timedSubTasks = getTimedSubTasks(
      base.tasks.map((task) => task.id),
      base.dayStr,
    );
    const nextDays = base.nextDays.map((day) => {
      const daySubTasks = getTimedSubTasks(
        planIdsByDay.get(day.dayStr) ?? [],
        day.dayStr,
      );
      const overdue = overdueByDay[day.dayStr];
      const skipOverdueCfgIds = skipOverdueCfgIdsByDay.get(day.dayStr) ?? NO_CFG_IDS;
      return {
        ...day,
        ...(daySubTasks.length && { timedSubTasks: daySubTasks }),
        ...(habitsByDay?.[day.dayStr] && { habits: habitsByDay[day.dayStr] }),
        ...(overdue && {
          overdue: overdue.ids.flatMap((id) => {
            const task = taskEntities[id];
            return task && !isDeletedOnFirstRun(task, skipOverdueCfgIds, taskEntities)
              ? [toWidgetTask(task)]
              : [];
          }),
          ...(overdue.hasMore && { overdueHasMore: true as const }),
        }),
      };
    });
    return {
      ...base,
      ...(timedSubTasks.length && { timedSubTasks }),
      ...(habitsByDay && { habits: habitsByDay[base.dayStr] ?? [] }),
      projectColors,
      nextDays,
      quickAdd: getQuickAddConfig(localization, reminder, tasksCfg, projectState),
    };
  },
);

/** Android pushes the snapshot with habits; iOS keeps the plain widget data. */
export const getWidgetPushSelector = (
  isAndroid: boolean,
): typeof selectWidgetSnapshot | typeof selectWidgetData =>
  isAndroid ? selectWidgetSnapshot : selectWidgetData;

export const selectWidgetPushData = getWidgetPushSelector(IS_ANDROID_WEB_VIEW);
